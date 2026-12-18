//! SWC's Stmt cannot represent a static import. Parse these declarations
//! individually with SWC, then leave a same-offset statement for the
//! enclosing parse. Use `debugger` rather than `;` so the placeholder
//! cannot be absorbed by an unterminated directive or a prior expression.
use crate::{edits::span, Result};
use std::collections::BTreeMap;
use swc_common::{BytePos, Span, Spanned};
use swc_ecma_ast::*;
use swc_ecma_parser::{Lexer, Parser, StringInput, Syntax};
use swc_ecma_visit::{Visit, VisitWith};

pub type Imports = BTreeMap<BytePos, ImportDecl>;

pub fn extract(
    source: &str,
    syntax: Syntax,
    starts: Vec<BytePos>,
) -> Result<(Option<String>, Imports)> {
    let mut imports = Imports::new();
    if starts.is_empty() {
        return Ok((None, imports));
    }
    let mut masked = source.as_bytes().to_vec();
    let mut last = 0;
    for pos in starts {
        let start = pos.0 as usize - 1;
        if start < last {
            return Err("nested");
        }
        let input = StringInput::new(
            source.get(start..).ok_or("span")?,
            pos,
            BytePos(1 + source.len() as u32),
        );
        let mut parser = Parser::new_from(Lexer::new(syntax, EsVersion::Es2022, input, None));
        let item = parser.parse_module_item().map_err(|_| "nested")?;
        let ModuleItem::ModuleDecl(ModuleDecl::Import(decl)) = item else {
            return Err("nested");
        };
        if !parser.take_errors().is_empty() || decl.span.lo != pos {
            return Err("nested");
        }
        let range = span(decl.span)?;
        last = range.end;
        let bytes = masked.get_mut(range).ok_or("span")?;
        for b in bytes.iter_mut() {
            if !matches!(*b, b'\n' | b'\r') {
                *b = b' ';
            }
        }
        bytes
            .get_mut(..8)
            .ok_or("span")?
            .copy_from_slice(b"debugger");
        if bytes.len() > 8 {
            bytes[8] = b';';
        }
        imports.insert(pos, decl);
    }
    Ok((
        Some(String::from_utf8(masked).map_err(|_| "span")?),
        imports,
    ))
}

pub fn directive(stmt: &Stmt) -> Option<&Str> {
    if let Stmt::Expr(s) = stmt {
        if let Expr::Lit(Lit::Str(lit)) = s.expr.unwrap_parens() {
            return Some(lit);
        }
    }
    None
}

#[derive(Default)]
pub struct Locations {
    // None means the import was the entire body of a braceless statement.
    pub targets: BTreeMap<BytePos, Option<BytePos>>,
}

impl Locations {
    pub fn find(module: &Module, imports: &Imports) -> Result<Self> {
        let mut locations = Self::default();
        if !imports.is_empty() {
            module.visit_with(&mut locations);
            if imports.keys().any(|id| !locations.targets.contains_key(id)) {
                return Err("nested-position");
            }
        }
        Ok(locations)
    }

    fn body(&mut self, mut at: BytePos, stmts: &[Stmt]) {
        for stmt in stmts.iter().take_while(|stmt| directive(stmt).is_some()) {
            at = stmt.span().hi;
        }
        for stmt in stmts {
            if let Stmt::Debugger(marker) = stmt {
                self.targets.insert(marker.span.lo, Some(at));
            }
        }
    }

    fn block(&mut self, span: Span, stmts: &[Stmt]) {
        self.body(span.lo + BytePos(1), stmts);
    }
}

impl Visit for Locations {
    fn visit_block_stmt(&mut self, node: &BlockStmt) {
        self.block(node.span, &node.stmts);
        node.visit_children_with(self);
    }

    fn visit_function_body(&mut self, node: &FunctionBody) {
        self.block(node.span, &node.stmts);
        node.visit_children_with(self);
    }

    fn visit_static_block(&mut self, node: &StaticBlock) {
        // Reify wraps the individual import when its immediate parent is
        // StaticBlock, rather than hoisting into a BlockStatement.
        node.body.visit_children_with(self);
    }

    fn visit_switch_case(&mut self, node: &SwitchCase) {
        if let Some(first) = node.cons.first() {
            self.body(first.span().lo, &node.cons);
        }
        node.visit_children_with(self);
    }

    fn visit_debugger_stmt(&mut self, node: &DebuggerStmt) {
        self.targets.entry(node.span.lo).or_insert(None);
    }
}
