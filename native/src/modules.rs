use crate::{
    edits::{span, Edits},
    expressions,
    nested::{directive, Imports, Locations},
    patterns::{names, Pattern},
    Options, Output, Result,
};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use swc_common::{Span, Spanned};
use swc_ecma_ast::*;

// Keep declaration order, including for different exports of one local.
type Pairs<'a> = Vec<(&'a str, &'a str)>;
pub type Live<'a> = HashMap<&'a str, Vec<&'a str>>;

struct Plan<'a> {
    options: &'a Options,
    edits: Edits<'a>,
    exported: HashSet<&'a str>,
    getters: Pairs<'a>,
    constants: Pairs<'a>,
    live: Live<'a>,
    links: String,
    key: usize,
}

pub fn transform(
    source: &str,
    module: &Module,
    imports: &Imports,
    options: &Options,
) -> Result<Output> {
    let mut plan = Plan {
        options,
        edits: Edits::new(source),
        exported: HashSet::new(),
        getters: vec![],
        constants: vec![],
        live: HashMap::new(),
        links: String::new(),
        key: 0,
    };
    let mut changed = !imports.is_empty();
    let locations = Locations::find(module, imports)?;
    let mut nested = imports.values().peekable();
    let mut headers = BTreeMap::<usize, String>::new();
    for (i, item) in module.body.iter().enumerate() {
        if let ModuleItem::ModuleDecl(decl) = item {
            plan.declaration(decl, module.body.get(i + 1))?;
            changed = true;
        }
        // Link keys are file-wide and assigned in source order. A nested
        // import does not add a dependency wait to the outer module.
        while let Some(d) = nested.next_if(|d| d.span.lo < item.span().hi) {
            let range = span(d.span)?;
            let link = plan.import(d)?;
            if let Some(pos) = locations.targets[&d.span.lo] {
                let at = pos.0 as usize - 1;
                let header = headers.entry(at).or_default();
                if header.is_empty()
                    && at > 0
                    && matches!(source.as_bytes().get(at - 1), Some(b'\'' | b'"'))
                {
                    header.push(';');
                }
                *header += &link;
                plan.edits.remove(range)?;
            } else {
                // In MagicString the synthetic closing brace shares the
                // following token's prependRight slot. Defer adjacent edits.
                let after = source.get(range.end..).ok_or("span")?;
                if after.starts_with(|c: char| !c.is_whitespace() && c != '}' && c != ';') {
                    return Err("adjacent-import");
                }
                plan.edits.hoist(range.start, format!("{{{link}"));
                plan.edits.hoist(range.end, "}".into());
                plan.edits.remove(range)?;
            }
        }
    }
    if nested.next().is_some() {
        return Err("nested-position");
    }
    for (at, header) in headers {
        plan.edits.hoist(at, header);
    }

    // Collect all exports before looking at writes, including those before
    // the export statement. Never partially apply a rejected transform.
    let info = expressions::analyze(
        module,
        options,
        &plan.live,
        imports,
        &mut plan.edits,
        changed,
    )?;
    changed |= info.dynamic;
    let has_await = options.force_await || info.has_await;
    let wait =
        options.top_level_await && (!plan.links.is_empty() || has_await) && !options.force_wrap;
    let wrap = options.force_wrap || wait;
    let alias = &options.alias;
    if !changed && !wrap && !options.module && alias == "module" {
        return Err("no-edits");
    }

    let mut at = 0;
    let mut strict = options.strict;
    for item in &module.body {
        let ModuleItem::Stmt(stmt) = item else { break };
        let Some(lit) = directive(stmt) else { break };
        if lit.value == "use strict" {
            strict = false;
        }
        at = span(stmt.span())?.end;
    }
    let mut header = String::new();
    if strict && (changed || options.module) {
        if !wait {
            header += "\"use strict\";";
        }
    } else if at > 0 && matches!(source.as_bytes().get(at - 1), Some(b'\'' | b'"')) {
        header.push(';');
    }
    plan.getters(&mut header, &plan.getters, false);
    plan.getters(&mut header, &plan.constants, true);
    header += &plan.links;
    if wait {
        header += if plan.links.is_empty() {
            "__reifyWaitForDeps__();"
        } else {
            "if (__reifyWaitForDeps__()) (await __reifyWaitForDeps__())();"
        };
    }
    plan.edits.hoist(at, header);

    let mut prefix = String::new();
    let mut suffix = String::new();
    if options.final_pass {
        if wrap {
            prefix = format!("!module.wrapAsync(async function ({alias}, __reifyWaitForDeps__, __reifyAsyncResult__) {{\"use strict\"; try {{");
            suffix = format!("//*/\n__reifyAsyncResult__();}} catch (_reifyError) {{ __reifyAsyncResult__(_reifyError); }}}}, {{ self: this, async: {has_await} }});");
        } else if alias != "module" {
            prefix = format!("!function({alias}){{");
            suffix = "//*/\n}.call(this,module);".into();
        }
    }
    Ok(Output {
        code: Some(plan.edits.render(prefix, &suffix)?),
        // JS computes this before adding strict mode and wrappers.
        identical: !changed,
        regexps: info.regexps,
        ..Default::default()
    })
}

fn export_name(name: &ModuleExportName) -> Result<&str> {
    match name {
        ModuleExportName::Ident(id) => Ok(&id.sym),
        ModuleExportName::Str(_) => Err("string-name"),
    }
}

impl<'a> Plan<'a> {
    fn declaration(&mut self, decl: &'a ModuleDecl, next: Option<&ModuleItem>) -> Result<()> {
        let mut range = span(decl.span())?;
        match decl {
            ModuleDecl::Import(d) => {
                let link = self.import(d)?;
                self.links += &link;
            }
            ModuleDecl::ExportAll(d) if d.with.is_none() => {
                let src = span(d.src.span)?;
                let spec = self.edits.slice(src.clone())?;
                self.links += &self.edits.padded(
                    range.start..src.start,
                    format!("{}.link({spec}", self.options.alias),
                )?;
                self.links += &self.edits.padded(
                    src.end..range.end,
                    format!(",{{\"*\":\"*\"}},{});", self.key),
                )?;
                self.key += 1;
            }
            ModuleDecl::ExportNamed(d) if d.with.is_none() => {
                let mut pairs = vec![];
                for s in &d.specifiers {
                    let (local, exported) = match s {
                        ExportSpecifier::Named(n) => {
                            let local = export_name(&n.orig)?;
                            let exported = match &n.exported {
                                Some(n) => export_name(n)?,
                                None => local,
                            };
                            (local, exported)
                        }
                        ExportSpecifier::Namespace(n) => {
                            let name = export_name(&n.name)?;
                            if name.is_reserved() {
                                return Err("namespace");
                            }
                            ("*", name)
                        }
                        ExportSpecifier::Default(n) => {
                            if n.exported.is_reserved() {
                                return Err("default-name");
                            }
                            ("default", &*n.exported.sym)
                        }
                    };
                    if d.src.is_some() {
                        pairs.push((local, exported));
                    } else {
                        self.export(exported, local, false)?;
                    }
                }
                if let Some(src) = &d.src {
                    let link = self.link(src, pairs, true)?;
                    self.links += &link;
                }
            }
            ModuleDecl::ExportDecl(d) => {
                match &d.decl {
                    Decl::Var(v) => {
                        for item in &v.decls {
                            for name in names(Pattern::Pat(&item.name)) {
                                self.export(name, name, v.kind == VarDeclKind::Const)?;
                            }
                        }
                    }
                    Decl::Fn(f) => self.export(&f.ident.sym, &f.ident.sym, false)?,
                    Decl::Class(c) => self.export(&c.ident.sym, &c.ident.sym, false)?,
                    _ => return Err("declaration"),
                }
                range.end = span(d.decl.span())?.start;
            }
            ModuleDecl::ExportDefaultDecl(d) => {
                let id = match &d.decl {
                    DefaultDecl::Fn(f) => &f.ident,
                    DefaultDecl::Class(c) => &c.ident,
                    _ => return Err("default"),
                };
                // Reify's Acorn extension consumes the semicolon after a
                // default function/class. SWC represents it as an empty stmt.
                if let Some(next) = next {
                    let following = span(next.span())?;
                    if matches!(next, ModuleItem::Stmt(Stmt::Empty(_))) {
                        range.end = following.end;
                    } else if !self
                        .edits
                        .slice(range.end..following.start)?
                        .contains(['\r', '\n', '\u{2028}', '\u{2029}'])
                    {
                        return Err("default-asi");
                    }
                }
                return self.default_export(range, d.decl.span(), id.as_ref(), false);
            }
            ModuleDecl::ExportDefaultExpr(d) => {
                let expr = d.expr.unwrap_parens();
                let id = match expr {
                    Expr::Fn(f) => f.ident.as_ref(),
                    _ => None,
                };
                return self.default_export(range, expr.span(), id, matches!(expr, Expr::Seq(_)));
            }
            _ => return Err("declaration"),
        }
        self.edits.remove(range)
    }

    fn default_export(
        &mut self,
        range: Range<usize>,
        child: Span,
        id: Option<&'a Ident>,
        sequence: bool,
    ) -> Result<()> {
        let child = span(child)?;
        let start = range.start..child.start;
        let end = child.end..range.end;
        if let Some(id) = id {
            // Named defaults use a getter but do not register assignment
            // aliases in the reference visitor.
            if !self.exported.insert("default") {
                return Err("duplicate");
            }
            self.getters.push(("default", &id.sym));
            self.edits.remove(start)?;
            self.edits.remove(end)
        } else {
            let mut prefix = format!("{}.exportDefault(", self.options.alias);
            if sequence {
                prefix.push('(');
            }
            self.edits.replace(start, prefix)?;
            self.edits
                .replace(end, if sequence { "));" } else { ");" }.into())
        }
    }

    fn export(&mut self, exported: &'a str, local: &'a str, constant: bool) -> Result<()> {
        if !self.exported.insert(exported) {
            return Err("duplicate");
        }
        if constant {
            self.constants.push((exported, local));
        } else {
            self.getters.push((exported, local));
            self.live.entry(local).or_default().push(exported);
        }
        Ok(())
    }

    fn getters(&self, out: &mut String, pairs: &Pairs<'_>, constant: bool) {
        if pairs.is_empty() {
            return;
        }
        *out += &self.options.alias;
        *out += ".export({";
        for (i, (key, local)) in pairs.iter().enumerate() {
            if i != 0 {
                out.push(',');
            }
            if self.options.legacy {
                *out += &format!("{key}:function(){{return {local}}}");
            } else {
                *out += &format!("{key}:()=>{local}");
            }
        }
        *out += if constant { "},true);" } else { "});" };
    }

    fn import(&mut self, d: &ImportDecl) -> Result<String> {
        if d.with.is_some() || d.phase != ImportPhase::Evaluation {
            return Err("import");
        }
        let mut pairs = vec![];
        for part in &d.specifiers {
            let local = &*part.local().sym;
            let key = match part {
                ImportSpecifier::Default(_) => "default",
                ImportSpecifier::Namespace(_) => "*",
                ImportSpecifier::Named(s) => match &s.imported {
                    Some(id) => export_name(id)?,
                    None => local,
                },
            };
            pairs.push((key, local));
        }
        self.link(&d.src, pairs, false)
    }

    fn link(&mut self, src: &Str, pairs: Pairs<'_>, reexport: bool) -> Result<String> {
        let spec = self.edits.slice(span(src.span)?)?;
        let mut text = String::new();
        let out = &mut text;
        if !reexport && !pairs.is_empty() {
            *out += if self.options.generate_let && !self.options.legacy {
                "let "
            } else {
                "var "
            };
            for (i, (_, local)) in pairs.iter().enumerate() {
                if i != 0 {
                    out.push(',');
                }
                *out += local;
            }
            out.push(';');
        }
        *out += &format!("{}.link({spec}", self.options.alias);
        if pairs.is_empty() {
            *out += ");";
            return Ok(text);
        }

        let mut keys = vec![];
        let mut groups = HashMap::new();
        for (key, local) in pairs {
            let locals = groups.entry(key).or_insert_with(|| {
                keys.push(key);
                Vec::new()
            });
            if !locals.contains(&local) {
                locals.push(local);
            }
        }
        *out += ",{";
        for (i, key) in keys.into_iter().enumerate() {
            if i != 0 {
                out.push(',');
            }
            let locals = &groups[key];
            // safeKey permits '$' only as the first character.
            if key == "*" || !key.is_ascii() || key.bytes().skip(1).any(|b| b == b'$') {
                *out += &format!("\"{key}\"");
            } else {
                *out += key;
            }
            if reexport {
                out.push(':');
                if locals.len() == 1 {
                    *out += &format!("\"{}\"", locals[0]);
                } else {
                    *out += &format!("[\"{}\"]", locals.join("\",\""));
                }
            } else {
                if self.options.legacy {
                    *out += ":function";
                }
                let mut param = "v".to_string();
                while locals.contains(&param.as_str()) {
                    param.insert(0, '_');
                }
                *out += &format!("({param}){{{}={param}}}", locals.join("="));
            }
        }
        *out += &format!("}},{});", self.key);
        self.key += 1;
        Ok(text)
    }
}
