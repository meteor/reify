//! Reify's synchronous text compiler. Use SWC for syntax and scopes, but edit
//! the original bytes instead of printing an AST or lowering to CommonJS.
mod edits;
mod expressions;
mod extensions;
mod lexer;
mod modules;
mod nested;
mod patterns;

use swc_common::BytePos;
use swc_ecma_ast::EsVersion;
use swc_ecma_parser::{EsSyntax, Lexer, StringInput, Syntax};

type Result<T> = std::result::Result<T, &'static str>;

#[cfg_attr(not(test), napi_derive::napi(object))]
pub struct Options {
    pub strict: bool,
    pub generate_let: bool,
    pub legacy: bool,
    pub alias: String,
    pub dynamic_import: String,
    pub module: bool,
    pub top_level_await: bool,
    pub force_await: bool,
    pub force_wrap: bool,
    pub final_pass: bool,
}

#[derive(Debug, Default)]
#[cfg_attr(not(test), napi_derive::napi(object))]
pub struct Output {
    pub code: Option<String>,
    pub identical: bool,
    pub unsupported: Option<String>,
    pub regexps: Option<Vec<String>>,
    pub identifiers: Option<Vec<String>>,
}

#[cfg(not(test))]
#[napi_derive::napi]
pub fn compile_module(source: String, options: Options) -> Output {
    compile(&source, &options).unwrap_or_else(|reason| Output {
        unsupported: Some(reason.into()),
        ..Default::default()
    })
}

fn compile(source: &str, options: &Options) -> Result<Output> {
    if source.len() > 256 * 1024 || source.contains('\0') {
        return Err("input");
    }

    // Positions are one-based UTF-8 bytes throughout. Never index a JS string
    // with an SWC position or send the tree across the Node-API boundary.
    let input = StringInput::new(source, BytePos(1), BytePos(1 + source.len() as u32));
    let syntax = Syntax::Es(EsSyntax {
        allow_return_outside_function: true,
        export_default_from: true,
        ..Default::default()
    });
    let checks = lexer::preflight(source, Lexer::new(syntax, EsVersion::Es2022, input, None))?;
    let (masked, imports) = nested::extract(source, syntax, checks.nested)?;
    let text = masked.as_deref().unwrap_or(source);
    let module = extensions::parse(text, syntax, &checks.declarations)?;
    let mut output = modules::transform(source, &module, &imports, options)?;
    output.identifiers = checks.identifiers;
    Ok(output)
}

#[cfg(test)]
mod tests;
