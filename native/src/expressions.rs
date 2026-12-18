use crate::{
    edits::{span, Edits},
    modules::Live,
    nested::Imports,
    patterns::{names, Pattern},
    Options, Result,
};
use std::collections::HashSet;
use swc_common::{Span, Spanned};
use swc_ecma_ast::*;
use swc_ecma_visit::{Visit, VisitWith};

#[derive(Default)]
pub struct Info {
    pub has_await: bool,
    pub dynamic: bool,
    pub regexps: Option<Vec<String>>,
}

// Match the reference's periscopic scopes, including function-scoped var
// and block-scoped let. Only exported locals can affect emitted setters.
#[derive(Default)]
struct Scope<'a> {
    parent: usize,
    function: usize,
    bindings: HashSet<&'a str>,
}

struct Write<'a> {
    span: Span,
    scope: usize,
    targets: Vec<&'a str>,
}

struct Analysis<'a, 'b> {
    options: &'a Options,
    live: &'b Live<'a>,
    imports: &'b Imports,
    edits: &'b mut Edits<'a>,
    scopes: Vec<Scope<'a>>,
    current: usize,
    writes: Vec<Write<'a>>,
    in_setters: bool,
    in_import: bool,
    info: Info,
    error: Option<&'static str>,
}

pub fn analyze<'a>(
    module: &Module,
    options: &'a Options,
    live: &Live<'a>,
    imports: &Imports,
    edits: &mut Edits<'a>,
    changed: bool,
) -> Result<Info> {
    let mut analysis = Analysis {
        options,
        live,
        imports,
        edits,
        scopes: vec![Scope::default()],
        current: 0,
        writes: vec![],
        in_setters: false,
        in_import: false,
        info: Info::default(),
        error: None,
    };
    for item in &module.body {
        if let ModuleItem::Stmt(Stmt::Expr(stmt)) = item {
            if matches!(stmt.expr.unwrap_parens(), Expr::Await(_)) {
                analysis.info.has_await = true;
            }
        }
        item.visit_with(&mut analysis);
        if let Some(reason) = analysis.error {
            return Err(reason);
        }
    }
    if changed || analysis.info.dynamic {
        analysis.setters()?;
    }
    Ok(analysis.info)
}

impl<'a> Analysis<'a, '_> {
    fn scoped(&mut self, function: bool, walk: impl FnOnce(&mut Self)) {
        let parent = self.current;
        self.current = self.scopes.len();
        self.scopes.push(Scope {
            parent,
            function: if function {
                self.current
            } else {
                self.scopes[parent].function
            },
            ..Default::default()
        });
        walk(self);
        self.current = parent;
    }

    fn declare(&mut self, name: &str, scope: usize) {
        if let Some((&name, _)) = self.live.get_key_value(name) {
            self.scopes[scope].bindings.insert(name);
        }
    }

    fn pattern(&mut self, pat: &Pat, scope: usize) {
        if !self.live.is_empty() {
            for name in names(Pattern::Pat(pat)) {
                self.declare(name, scope);
            }
        }
    }

    fn write(&mut self, span: Span, names: Vec<&str>) {
        if self.in_setters {
            return;
        }
        let targets: Vec<_> = names
            .into_iter()
            .filter_map(|name| self.live.get_key_value(name).map(|(&key, _)| key))
            .collect();
        if !targets.is_empty() {
            self.writes.push(Write {
                span,
                scope: self.current,
                targets,
            });
        }
    }

    // Resolve only after the walk so declarations *after* a write shadow
    // the outer binding too. The empty target list denotes direct eval.
    fn setters(&mut self) -> Result<()> {
        let mut budget = 4 * 1024 * 1024usize;
        for write in &self.writes {
            let mut keys = vec![];
            for name in &write.targets {
                let mut scope = write.scope;
                while scope != 0 && !self.scopes[scope].bindings.contains(name) {
                    scope = self.scopes[scope].parent;
                }
                if scope == 0 {
                    if write.scope != 0 && !self.scopes[0].bindings.contains(name) {
                        return Err("unbound");
                    }
                    for key in &self.live[name] {
                        budget = budget.checked_sub(key.len() + 3).ok_or("complexity")?;
                        keys.push(*key);
                    }
                }
            }
            let suffix = if write.targets.is_empty() {
                ")".into()
            } else if keys.is_empty() {
                continue;
            } else {
                format!(",[\"{}\"])", keys.join("\",\""))
            };
            let range = span(write.span)?;
            // The JS visitor prunes a name immediately preceded by '.'.
            if self.edits.slice(0..range.start)?.ends_with("...") {
                return Err("spread-write");
            }
            self.edits
                .wrap(range, format!("{}.runSetters(", self.options.alias), suffix);
        }
        Ok(())
    }

    fn call(&mut self, span: Span, callee: &Expr, walk: impl FnOnce(&mut Self)) {
        let parenthesized = matches!(callee, Expr::Paren(_));
        let callee = callee.unwrap_parens();
        let old = self.in_setters;
        let member = match callee {
            Expr::Member(m) => Some(m),
            Expr::OptChain(chain) if !parenthesized => chain.base.as_member(),
            _ => None,
        };
        if let Some(m) = member {
            if is_id(&m.obj, &self.options.alias)
                && match &m.prop {
                    MemberProp::Ident(id) => id.sym == "runSetters",
                    MemberProp::Computed(c) => is_id(&c.expr, "runSetters"),
                    _ => false,
                }
            {
                self.in_setters = true;
            }
        }
        walk(self);
        self.in_setters = old;
        if !old && is_id(callee, "eval") {
            self.writes.push(Write {
                span,
                scope: self.current,
                targets: vec![],
            });
        }
    }
}

fn is_id(expr: &Expr, name: &str) -> bool {
    matches!(expr.unwrap_parens(), Expr::Ident(id) if id.sym == name)
}

impl Visit for Analysis<'_, '_> {
    fn visit_debugger_stmt(&mut self, node: &DebuggerStmt) {
        if let Some(decl) = self.imports.get(&node.span.lo) {
            if self.in_import {
                self.error = Some("nested-import-expression");
            }
            self.visit_import_decl(decl);
        }
    }

    fn visit_import_decl(&mut self, node: &ImportDecl) {
        for s in &node.specifiers {
            self.declare(&s.local().sym, self.current);
        }
    }

    fn visit_var_decl(&mut self, node: &VarDecl) {
        let scope = if node.kind == VarDeclKind::Var {
            self.scopes[self.current].function
        } else {
            self.current
        };
        for d in &node.decls {
            self.pattern(&d.name, scope);
        }
        node.visit_children_with(self);
    }

    fn visit_class_decl(&mut self, node: &ClassDecl) {
        self.declare(&node.ident.sym, self.current);
        node.visit_children_with(self);
    }

    fn visit_default_decl(&mut self, node: &DefaultDecl) {
        match node {
            DefaultDecl::Fn(f) => {
                if let Some(id) = &f.ident {
                    self.declare(&id.sym, self.current);
                }
                f.function.visit_with(self);
            }
            DefaultDecl::Class(c) => {
                if let Some(id) = &c.ident {
                    self.declare(&id.sym, self.current);
                }
                c.class.visit_with(self);
            }
            _ => self.error = Some("declaration"),
        }
    }

    fn visit_fn_decl(&mut self, node: &FnDecl) {
        self.declare(&node.ident.sym, self.current);
        node.visit_children_with(self);
    }

    fn visit_fn_expr(&mut self, node: &FnExpr) {
        self.scoped(true, |v| {
            if let Some(id) = &node.ident {
                v.declare(&id.sym, v.current);
            }
            node.function.visit_children_with(v);
        });
    }

    fn visit_param(&mut self, node: &Param) {
        self.pattern(&node.pat, self.current);
        node.visit_children_with(self);
    }

    fn visit_arrow_expr(&mut self, node: &ArrowExpr) {
        self.scoped(true, |v| {
            for param in &node.params {
                v.pattern(param, v.current);
            }
            node.visit_children_with(v);
        });
    }

    fn visit_function(&mut self, node: &Function) {
        self.scoped(true, |v| node.visit_children_with(v));
    }

    fn visit_constructor(&mut self, node: &Constructor) {
        self.scoped(true, |v| node.visit_children_with(v));
    }

    fn visit_function_body(&mut self, node: &FunctionBody) {
        self.scoped(false, |v| node.visit_children_with(v));
    }

    fn visit_block_stmt(&mut self, node: &BlockStmt) {
        self.scoped(false, |v| node.visit_children_with(v));
    }

    fn visit_static_block(&mut self, node: &StaticBlock) {
        // ESTree StaticBlock holds statements directly. Periscopic does
        // not create a BlockStatement scope for this synthetic SWC block.
        node.body.visit_children_with(self);
    }

    fn visit_for_stmt(&mut self, node: &ForStmt) {
        self.scoped(false, |v| node.visit_children_with(v));
    }

    fn visit_for_in_stmt(&mut self, node: &ForInStmt) {
        self.scoped(false, |v| node.visit_children_with(v));
    }

    fn visit_for_of_stmt(&mut self, node: &ForOfStmt) {
        self.scoped(false, |v| node.visit_children_with(v));
    }

    fn visit_catch_clause(&mut self, node: &CatchClause) {
        self.scoped(false, |v| {
            if let Some(param) = &node.param {
                v.pattern(param, v.current);
            }
            node.visit_children_with(v);
        });
    }

    fn visit_assign_expr(&mut self, node: &AssignExpr) {
        node.visit_children_with(self);
        if self.live.is_empty() {
            return;
        }
        // A rest-only write may be pruned by findLikelyIndexes because
        // the name follows a dot. The outcome also depends on the RHS.
        if let AssignTarget::Pat(pat) = &node.left {
            if span(pat.span())
                .and_then(|r| self.edits.slice(r))
                .map_or(true, |s| s.contains("..."))
            {
                self.error = Some("rest-write");
                return;
            }
        }
        match &node.left {
            AssignTarget::Simple(SimpleAssignTarget::Ident(i)) => {
                self.write(node.span, vec![&i.sym])
            }
            AssignTarget::Simple(SimpleAssignTarget::Paren(p)) => {
                if let Expr::Ident(i) = p.expr.unwrap_parens() {
                    self.write(node.span, vec![&i.sym]);
                }
            }
            AssignTarget::Pat(AssignTargetPat::Array(a)) => {
                self.write(node.span, names(Pattern::Array(a)))
            }
            AssignTarget::Pat(AssignTargetPat::Object(o)) => {
                self.write(node.span, names(Pattern::Object(o)))
            }
            _ => {}
        }
    }

    fn visit_update_expr(&mut self, node: &UpdateExpr) {
        node.visit_children_with(self);
        if let Expr::Ident(i) = node.arg.unwrap_parens() {
            self.write(node.span, vec![&i.sym]);
        }
    }

    fn visit_call_expr(&mut self, node: &CallExpr) {
        match &node.callee {
            Callee::Import(import) => {
                if import.phase != ImportPhase::Evaluation
                    || node.args.len() != 1
                    || node.args[0].spread.is_some()
                {
                    self.error = Some("dynamic-import");
                    return;
                }
                let old = self.in_import;
                if !old && !self.options.dynamic_import.is_empty() {
                    let name = format!("{}.{}", self.options.alias, self.options.dynamic_import);
                    let replacement = span(import.span).and_then(|r| {
                        if self.edits.slice(r.clone())? != "import"
                            || self.edits.slice(0..r.start)?.ends_with("...")
                        {
                            return Err("dynamic-import");
                        }
                        self.edits.replace(r, name)
                    });
                    if let Err(reason) = replacement {
                        self.error = Some(reason);
                    }
                    self.info.dynamic = true;
                }
                // Acorn's ImportExpression is a leaf for the module visitor,
                // but assignments in the argument are still observable.
                self.in_import = true;
                node.visit_children_with(self);
                self.in_import = old;
            }
            Callee::Expr(expr) => self.call(node.span, expr, |v| node.visit_children_with(v)),
            _ => node.visit_children_with(self),
        }
    }

    fn visit_opt_call(&mut self, node: &OptCall) {
        self.call(node.span, &node.callee, |v| node.visit_children_with(v));
    }

    fn visit_await_expr(&mut self, node: &AwaitExpr) {
        if self.scopes[self.current].function == 0 && !self.in_import {
            // findModuleIndexes skips `...await`. Whether the JS visitor
            // reaches it depends on other keywords in that spread. Inside
            // a function this cannot affect the module's async flag.
            if self.options.top_level_await
                && span(node.span)
                    .and_then(|r| self.edits.slice(0..r.start))
                    .is_ok_and(|s| s.ends_with("..."))
            {
                self.error = Some("spread-await");
                return;
            }
            let is_wait = matches!(node.arg.unwrap_parens(), Expr::Call(call)
                if matches!(&call.callee, Callee::Expr(e) if is_id(e, "__reifyWaitForDeps__")));
            if !is_wait {
                self.info.has_await = true;
            }
        }
        node.visit_children_with(self);
    }

    fn visit_regex(&mut self, node: &Regex) {
        // SWC scans delimiters and flags but does not validate the pattern.
        // The binding asks the installed Acorn tokenizer to check just these
        // literals, not to build a second AST.
        match span(node.span).and_then(|r| self.edits.slice(r)) {
            Ok(text) => self
                .info
                .regexps
                .get_or_insert_with(Vec::new)
                .push(text.into()),
            Err(reason) => self.error = Some(reason),
        }
    }

    fn visit_invalid(&mut self, _: &Invalid) {
        self.error = Some("parse");
    }

    fn visit_using_decl(&mut self, _: &UsingDecl) {
        self.error = Some("declaration");
    }
}
