use super::*;
use crate::edits::Edits;

fn options() -> Options {
    Options {
        alias: "module".into(),
        final_pass: true,
        dynamic_import: "dynamicImport".into(),
        strict: false,
        legacy: false,
        generate_let: false,
        top_level_await: false,
        force_await: false,
        force_wrap: false,
        module: false,
    }
}

fn code(text: &str) -> String {
    compile(text, &options()).unwrap().code.unwrap()
}

#[test]
fn bound_depth_and_flat_operator_chains_before_parsing() {
    for text in [
        format!("export const n={}1", "(/*)*/".repeat(65)),
        format!("export const n={}x;", "x in ".repeat(600)),
        format!("export const n={}1;", "x+/*;*/".repeat(600)),
        format!("export const n={}1;", "function(){return 1;}+".repeat(300)),
        format!("export const n=`a${{{}1}}`;", "!".repeat(1025)),
    ] {
        assert_eq!(compile(&text, &options()).unwrap_err(), "complexity");
    }
}

#[test]
fn wide_modules_are_not_deep_chains() {
    let text = (0..400)
        .map(|i| format!("export function f{i}(a){{return a + {i}}}\n"))
        .collect::<String>();
    let output = code(&text);
    assert!(output.contains("f399:()=>f399"));
    assert_eq!(output.matches("function ").count(), 400);
}

#[test]
fn byte_spans_preserve_astral_and_crlf() {
    let input = "/*🌍*/import {\r\nx\r\n} from 'm';export const y=x;";
    assert_eq!(code(input),
        "module.export({y:()=>y},true);var x;module.link('m',{x(v){x=v}},0);/*🌍*/\r\n\r\nconst y=x;");
    assert_eq!(
        code("export *\r\nfrom 'm';"),
        "module.link('m'\r\n,{\"*\":\"*\"},0);\r\n"
    );
}

#[test]
fn validate_only_uncertain_tokens_in_the_selected_acorn() {
    let input = "export const x={π:'🌍',y:obj.\u{1e4d0},z:/a+/g};";
    let output = compile(input, &options()).unwrap();
    assert_eq!(output.identifiers.unwrap(), ["π", "\u{1e4d0}"]);
    assert_eq!(output.regexps.unwrap(), ["/a+/g"]);
    assert!(compile("export const x='π';", &options())
        .unwrap()
        .identifiers
        .is_none());
}

#[test]
fn late_bindings_nested_scopes_and_direct_eval() {
    assert_eq!(code("let x=1;export {x,x as y}; function f(x){x++;} x+=1;"),
        "module.export({x:()=>x,y:()=>x});let x=1; function f(x){x++;} module.runSetters(x+=1,[\"x\",\"y\"]);");
    assert_eq!(code("export let x; const a=()=>{x++; var x;}; function f(){try{}catch(x){x++;}x++;}"),
        "module.export({x:()=>x});let x; const a=()=>{x++; var x;}; function f(){try{}catch(x){x++;}module.runSetters(x++,[\"x\"]);}");
    assert_eq!(code("export let a, b; a=b++;"),
        "module.export({a:()=>a,b:()=>b});let a, b; module.runSetters(a=module.runSetters(b++,[\"b\"]),[\"a\"]);");
    assert!(code("export let n=1;eval('n++');module.runSetters(n++);")
        .ends_with("module.runSetters(eval('n++'));module.runSetters(n++);"));
}

#[test]
fn pattern_order_and_holes() {
    assert_eq!(code("export let {a=1,b,c:d}=src, [e,,f]=rest; [a,f]=[f,a];"),
        "module.export({b:()=>b,d:()=>d,a:()=>a,e:()=>e,f:()=>f});let {a=1,b,c:d}=src, [e,,f]=rest; module.runSetters([a,f]=[f,a],[\"a\",\"f\"]);");
}

#[test]
fn reexports_group_aliases_and_avoid_setter_collisions() {
    assert_eq!(
        code("import {x as v, x as _v} from 'm';export {x as a,x as b} from 'z';"),
        "var v,_v;module.link('m',{x(__v){v=_v=__v}},0);module.link('z',{x:[\"a\",\"b\"]},1);"
    );
    assert_eq!(
        code("export * as a, * as b from 'm';"),
        "module.link('m',{\"*\":[\"a\",\"b\"]},0);"
    );
    assert_eq!(
        code("import foo, bar from 'm';"),
        "var foo,bar;module.link('m',{default(v){foo=bar=v}},0);"
    );
}

#[test]
fn default_declarations_and_expressions() {
    assert_eq!(
        code("export default class X {};"),
        "module.export({default:()=>X});class X {}"
    );
    assert_eq!(
        code("export default function () {return 1;};"),
        "module.exportDefault(function () {return 1;});"
    );
    assert_eq!(
        code("export default (one(), two());"),
        "module.exportDefault((one(), two()));"
    );
}

#[test]
fn nested_imports_share_link_keys_but_not_hoists() {
    assert_eq!(code("function f(){'use strict'\nimport x from 'm';return x} import y from 'n';"),
        "var y;module.link('n',{default(v){y=v}},1);function f(){'use strict';var x;module.link('m',{default(v){x=v}},0);\nreturn x} ");
    assert_eq!(
        code("if(ok) import 'm'; else import 'n';"),
        "if(ok) {module.link('m');} else {module.link('n');}"
    );
    assert!(
        code("export let n;function f(){import n from 'x'; n++;} n++;")
            .ends_with(" n++;} module.runSetters(n++,[\"n\"]);")
    );
}

#[test]
fn await_and_dependency_wait_are_distinct() {
    let mut opts = options();
    opts.top_level_await = true;
    let run = |s| compile(s, &opts).unwrap();
    let dep = run("import 'm';export async function f(){await import('n');}")
        .code
        .unwrap();
    assert!(dep.contains("module.link('m');if (__reifyWaitForDeps__())"));
    assert!(dep.contains("await module.dynamicImport('n')"));
    assert!(dep.ends_with("async: false });"));
    let awaited = run("await 1;");
    assert!(awaited.identical);
    let text = awaited.code.unwrap();
    assert!(text.contains("__reifyWaitForDeps__();await 1;"));
    assert!(text.ends_with("async: true });"));
    assert_eq!(text.matches("__reifyAsyncResult__();").count(), 1);
    assert!(!run("export const f=async()=>await 1;")
        .code
        .unwrap()
        .contains("wrapAsync"));
}

#[test]
fn refuse_partial_edits_and_recovered_syntax() {
    for text in [
        "export const x=1;export const =",
        "export const x=1; export const x=2;",
        "export let x; import 'x' with {type:'json'};",
        "export let x; import('x',{});",
        "export let x; if (ok) {export const y=2;}",
        "export let x; function f(){return import foo from 'm';}",
        "export const x=1;this.#field;",
        "export * as default from 'm';",
        "export default from 'm';",
        "export let x; [...x]=arr;",
        "export let x; new import('m');",
        "export let x; \\u0078++;",
    ] {
        assert!(compile(text, &options()).is_err(), "{text}");
    }
}

#[test]
fn reject_invalid_ranges() {
    let mut edits = Edits::new("🌍");
    assert!(edits.remove(1..2).is_err());
    assert!(edits.remove(0..5).is_err());
    edits.remove(0..4).unwrap();
    edits.remove(0..4).unwrap();
    assert!(edits.render(String::new(), "").is_err());
}
