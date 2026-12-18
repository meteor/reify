use swc_ecma_ast::*;

// Reify enumerates ESTree patterns breadth first (including Property and
// AssignmentPattern nodes). The order is observable in exports and setters.
#[derive(Clone, Copy)]
pub enum Pattern<'a> {
    Pat(&'a Pat),
    Array(&'a ArrayPat),
    Object(&'a ObjectPat),
    Property(&'a ObjectPatProp),
    Default(&'a Ident),
    Name(&'a Ident),
}

pub fn names(root: Pattern<'_>) -> Vec<&str> {
    let mut queue = vec![root];
    let mut result = vec![];
    let mut i = 0;
    while i < queue.len() {
        let item = queue[i];
        i += 1;
        match item {
            Pattern::Name(id) => result.push(&*id.sym),
            Pattern::Default(id) => queue.push(Pattern::Name(id)),
            Pattern::Pat(Pat::Ident(id)) => result.push(&*id.id.sym),
            Pattern::Pat(Pat::Assign(p)) => queue.push(Pattern::Pat(&p.left)),
            Pattern::Pat(Pat::Rest(p)) => queue.push(Pattern::Pat(&p.arg)),
            Pattern::Array(a) | Pattern::Pat(Pat::Array(a)) => {
                queue.extend(a.elems.iter().flatten().map(Pattern::Pat));
            }
            Pattern::Object(o) | Pattern::Pat(Pat::Object(o)) => {
                queue.extend(o.props.iter().map(Pattern::Property));
            }
            Pattern::Property(ObjectPatProp::Rest(p)) => queue.push(Pattern::Pat(&p.arg)),
            Pattern::Property(ObjectPatProp::KeyValue(p)) => queue.push(Pattern::Pat(&p.value)),
            Pattern::Property(ObjectPatProp::Assign(p)) => {
                queue.push(if p.value.is_some() {
                    Pattern::Default(&p.key)
                } else {
                    Pattern::Name(&p.key)
                });
            }
            Pattern::Pat(Pat::Expr(e)) => {
                if let Expr::Ident(id) = e.unwrap_parens() {
                    result.push(&*id.sym);
                }
            }
            Pattern::Pat(Pat::Invalid(_)) => {}
        }
    }
    result
}
