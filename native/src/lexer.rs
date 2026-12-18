use crate::{edits::span, Result};
use swc_common::BytePos;
use swc_ecma_parser::{input::Tokens, unstable::Token, Lexer};

#[derive(Default)]
pub struct Checks {
    pub nested: Vec<BytePos>,
    pub identifiers: Option<Vec<String>>,
    pub declarations: Vec<BytePos>,
}

// Bound parsing, recursive visits and AST drop before allocating the tree.
// Track the chain at *each* nesting level: a semicolon in a nested function
// must not reset its enclosing expression's budget.
pub fn preflight(source: &str, mut lexer: Lexer<'_>) -> Result<Checks> {
    use Token::*;
    let mut checks = Checks::default();
    let mut stack = Vec::new();
    let mut count = 0;
    let mut prev = Eof;
    let mut nested = None;
    let mut control = false;
    let mut exported_fn = false;
    while let Some(mut item) = lexer.next() {
        if let Some(start) = nested.take() {
            if matches!(item.token, Str | LBrace | Asterisk) || item.token.is_word() {
                checks.nested.push(start);
            }
        }
        if item.token == Import
            && !matches!(prev, Dot | OptionalChain)
            && (!stack.is_empty() || (prev == RParen && control) || matches!(prev, Else | Do))
        {
            nested = Some(item.span.lo);
        } else if stack.is_empty()
            && matches!(item.token, Import | Export)
            && !matches!(prev, Dot | OptionalChain)
        {
            checks.declarations.push(item.span.lo);
        }
        if matches!(item.token, Slash | DivEq) {
            // Only rescan unambiguous expression starts. In particular a
            // slash after a block or control-flow header can start a regexp.
            match prev {
                Eq | LBracket | LParen | Comma | Colon | Arrow | QuestionMark | Semi | Eof
                | Return | Throw | Default | Bang | Tilde | LogicalAnd | LogicalOr | EqEq
                | EqEqEq | NotEq | NotEqEq | NullishCoalescing => {
                    lexer.set_next_regexp(Some(item.span.lo));
                    item = lexer.next_token();
                    lexer.set_next_regexp(None);
                    if item.token != Regex {
                        return Err("parse");
                    }
                }
                Ident | Num | BigInt | Str | RBracket | This | True | False | Null => {}
                RParen if !control => {}
                _ => return Err("slash"),
            }
        }
        count += 1;
        if count > 1024 {
            return Err("complexity");
        }
        match item.token {
            Function if stack.is_empty() && prev == Export => exported_fn = true,
            LParen | LBracket | LBrace | TemplateHead => {
                if stack.len() >= 64 {
                    return Err("complexity");
                }
                stack.push((
                    item.token,
                    count,
                    matches!(prev, If | For | While | With | Catch),
                ));
            }
            RParen | RBracket | RBrace => {
                let (open, parent, header) = stack.pop().ok_or("parse")?;
                control = header;
                count = parent;
                match (open, item.token) {
                    // Exported function declarations are often emitted in
                    // long runs with no semicolon between them. Only reset
                    // at a declaration, never in a chain of fn expressions.
                    (LBrace, RBrace) if stack.is_empty() && exported_fn => {
                        exported_fn = false;
                        count = 0;
                    }
                    (LParen, RParen) | (LBracket, RBracket) | (LBrace, RBrace) => {}
                    (TemplateHead, RBrace) => {
                        item = lexer.rescan_template_token(item.span.lo, false);
                        match item.token {
                            TemplateMiddle => stack.push((TemplateHead, count, false)),
                            TemplateTail => {}
                            _ => return Err("parse"),
                        }
                    }
                    _ => return Err("parse"),
                }
            }
            Semi => count = stack.last().map_or(0, |&(_, parent, _)| parent),
            Hash => return Err("private-name"),
            // SWC accepts `new import(x)`, which Acorn rejects. Parentheses
            // around a dynamic import, as in `new (import(x))`, are distinct.
            Import if prev == New => return Err("new-import"),
            Error => return Err("parse"),
            Str | Regex | NoSubstitutionTemplateLiteral => {}
            _ => {
                // SWC's Unicode tables can be newer than the consuming
                // Acorn's, including for property names. Ask the installed
                // tokenizer to confirm these names, not an entire second AST.
                let text = source.get(span(item.span)?).ok_or("span")?;
                if text.contains('\\') {
                    return Err("identifier");
                }
                if !text.is_ascii() {
                    checks
                        .identifiers
                        .get_or_insert_with(Vec::new)
                        .push(text.into());
                }
            }
        }
        prev = item.token;
    }
    if !stack.is_empty() {
        return Err("parse");
    }
    Ok(checks)
}
