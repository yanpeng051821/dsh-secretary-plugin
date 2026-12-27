import MarkdownIt from 'markdown-it/browser';

// This renderer runs inside the reader's offline iframe. Keep only formatting.
// In particular, never emit destinations, image requests or user-supplied HTML.
const md = new MarkdownIt({ html: false, linkify: false, breaks: true }).disable('autolink');
const { escapeHtml } = md.utils;
const rules = md.renderer.rules;
rules.link_open = rules.link_close = () => '';
rules.text = rules.image = (tokens, i, options, env) => escapeHtml(env.labelOnly(tokens[i].content));
rules.fence = rules.code_block = (tokens, i) => '<pre><code>' + escapeHtml(tokens[i].content) + '</code></pre>';

// Levels 1–4 belong to the notebook outline, questions and citation titles.
const headingTag = token => token.tag === 'h1' || token.tag === 'h2' ? 'h5' : 'h6';
rules.heading_open = (tokens, i) => '<' + headingTag(tokens[i]) + '>';
rules.heading_close = (tokens, i) => '</' + headingTag(tokens[i]) + '>';
rules.table_open = () => '<div class="grid" tabindex="0"><table>';
rules.table_close = () => '</table></div>';

export function render(text, labelOnly, displayPaths) {
  // Ordinary notes keep their original sentence splitting and line spacing.
  if (!/[`*_~|\[]|^ {0,3}(?:#|>|-|=|\+|\d{1,9}[.)])/m.test(text)) return null;
  // Apply path masking before parsing (including code), then simplify links
  // and labels in prose only, leaving literal Markdown inside code untouched.
  const env = { labelOnly };
  const tokens = md.parse(displayPaths(text), env);
  const formatted = tokens.some(token => token.type === 'inline'
    ? token.children.some(child => child.type !== 'text' && child.type !== 'softbreak')
    : token.tag !== 'p');
  if (!formatted) return null;
  return '<div class="reader-md">' + md.renderer.render(tokens, md.options, env) + '</div>';
}
