use crate::Result;
use std::ops::Range;
use swc_common::Span;

pub fn span(span: Span) -> Result<Range<usize>> {
    let start = span.lo.0.checked_sub(1).ok_or("span")?;
    let end = span.hi.0.checked_sub(1).ok_or("span")?;
    Ok(start as usize..end as usize)
}

// Match MagicString's appendLeft / prependRight at shared boundaries.
// In particular `x = y++` closes the inner setter before the outer one.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Order {
    Close,
    Hoist,
    Open,
    Replace,
}

struct Edit {
    range: Range<usize>,
    order: Order,
    text: String,
}

pub struct Edits<'a> {
    source: &'a str,
    changes: Vec<Edit>,
}

impl<'a> Edits<'a> {
    pub fn new(source: &'a str) -> Self {
        Self {
            source,
            changes: vec![],
        }
    }

    pub fn slice(&self, range: Range<usize>) -> Result<&'a str> {
        self.source.get(range).ok_or("span")
    }

    // Preserve original LF and CRLF line counts even for removed comments.
    pub fn padded(&self, range: Range<usize>, mut text: String) -> Result<String> {
        let skip = text.bytes().filter(|&b| b == b'\n').count();
        for (i, line) in self.slice(range)?.split('\n').skip(skip).enumerate() {
            if i != 0 {
                text.push('\n');
            }
            if line.ends_with('\r') {
                text.push('\r');
            }
        }
        Ok(text)
    }

    pub fn replace(&mut self, range: Range<usize>, text: String) -> Result<()> {
        let text = self.padded(range.clone(), text)?;
        let order = if range.is_empty() {
            Order::Close
        } else {
            Order::Replace
        };
        if !range.is_empty() || !text.is_empty() {
            self.changes.push(Edit { range, text, order });
        }
        Ok(())
    }

    pub fn remove(&mut self, range: Range<usize>) -> Result<()> {
        self.replace(range, String::new())
    }

    pub fn hoist(&mut self, at: usize, text: String) {
        self.changes.push(Edit {
            range: at..at,
            order: Order::Hoist,
            text,
        });
    }

    pub fn wrap(&mut self, range: Range<usize>, prefix: String, suffix: String) {
        self.changes.push(Edit {
            range: range.start..range.start,
            order: Order::Open,
            text: prefix,
        });
        self.changes.push(Edit {
            range: range.end..range.end,
            order: Order::Close,
            text: suffix,
        });
    }

    pub fn render(mut self, mut out: String, suffix: &str) -> Result<String> {
        self.changes
            .sort_by(|a, b| (a.range.start, &a.order).cmp(&(b.range.start, &b.order)));
        out.reserve(self.source.len());
        let mut pos = 0;
        for edit in self.changes {
            out += self.source.get(pos..edit.range.start).ok_or("overlap")?;
            out += &edit.text;
            pos = edit.range.end;
        }
        out += self.source.get(pos..).ok_or("span")?;
        out += suffix;
        Ok(out)
    }
}
