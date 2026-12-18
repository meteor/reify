//! Reify accepts multiple comma-separated groups, such as
//! `import * as ns, { x }, other from "m"`. Retry only failed SWC parses.
//! Parse each leading group independently, leaving the last one and the
//! actual source literal at their original offsets for the module parser.
use crate::{edits::span, Result};
use std::collections::BTreeMap;
use swc_common::{BytePos, Spanned};
use swc_ecma_ast::*;
use swc_ecma_parser::{unstable::Token, Lexer, Parser, StringInput, Syntax};

fn module(text: &str, syntax: Syntax) -> Result<Module> {
    let input = StringInput::new(text, BytePos(1), BytePos(1 + text.len() as u32));
    let mut parser = Parser::new_from(Lexer::new(syntax, EsVersion::Es2022, input, None));
    let module = parser.parse_module().map_err(|_| "parse")?;
    if !parser.take_errors().is_empty() || module.shebang.is_some() {
        return Err("parse");
    }
    Ok(module)
}

fn leading_groups(source: &str, start: BytePos, syntax: Syntax) -> Result<Vec<usize>> {
    use Token::*;
    let offset = start.0 as usize - 1;
    let input = StringInput::new(
        source.get(offset..).ok_or("span")?,
        start,
        BytePos(1 + source.len() as u32),
    );
    let mut commas = vec![];
    let mut braces = false;
    for item in Lexer::new(syntax, EsVersion::Es2022, input, None).skip(1) {
        match item.token {
            LBrace if !braces => braces = true,
            RBrace if braces => braces = false,
            Comma if !braces => commas.push(span(item.span)?.start),
            From if !braces => return Ok(commas),
            Comma | Asterisk | As | Ident => {}
            t if braces && t.is_word() => {}
            _ => break,
        }
    }
    Ok(vec![])
}

pub fn parse(source: &str, syntax: Syntax, starts: &[BytePos]) -> Result<Module> {
    if let Ok(parsed) = module(source, syntax) {
        return Ok(parsed);
    }
    let mut masked = source.as_bytes().to_vec();
    let mut groups = BTreeMap::new();
    for &pos in starts {
        let commas = leading_groups(source, pos, syntax)?;
        if commas.is_empty() {
            continue;
        }
        let start = pos.0 as usize - 1;
        let keyword = source.get(start..start + 6).ok_or("span")?;
        let mut from = start + 6;
        let mut parts = vec![];
        for comma in commas {
            let group = source.get(from..comma).ok_or("span")?;
            let fragment = format!("{keyword} {group} from 'm';");
            let mut parsed = module(&fragment, syntax)?;
            if parsed.body.len() != 1 {
                return Err("extension");
            }
            match parsed.body.pop() {
                Some(ModuleItem::ModuleDecl(
                    d @ (ModuleDecl::Import(_) | ModuleDecl::ExportNamed(_)),
                )) => parts.push(d),
                _ => return Err("extension"),
            }
            from = comma + 1;
        }
        masked.get_mut(start + 6..from).ok_or("span")?.fill(b' ');
        groups.insert(pos, parts);
    }
    if groups.is_empty() {
        return Err("parse");
    }
    let mut parsed = module(std::str::from_utf8(&masked).map_err(|_| "span")?, syntax)?;
    for item in &mut parsed.body {
        if let Some(parts) = groups.remove(&item.span().lo) {
            for part in parts.into_iter().rev() {
                match (&mut *item, part) {
                    (ModuleItem::ModuleDecl(ModuleDecl::Import(d)), ModuleDecl::Import(p))
                        if !d.specifiers.is_empty() && p.phase == ImportPhase::Evaluation =>
                    {
                        d.specifiers.splice(..0, p.specifiers);
                    }
                    (
                        ModuleItem::ModuleDecl(ModuleDecl::ExportNamed(d)),
                        ModuleDecl::ExportNamed(p),
                    ) if d.src.is_some() && p.src.is_some() => {
                        d.specifiers.splice(..0, p.specifiers);
                    }
                    _ => return Err("extension"),
                }
            }
        }
    }
    if !groups.is_empty() {
        return Err("extension");
    }
    Ok(parsed)
}
