import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

// Keep the iframe self-contained. All JS must be assembled before the CSP digest.
export async function buildReader(root) {
  const parts = [
    'session-reader.html', 'notebook-frame-theme.mjs', 'reader-locale.js', 'reader-markdown.css',
    'reader-format.js', 'reader-format.css', 'reader-documents.js', 'reader-documents.css', 'reader-edit.js', 'reader-review.js',
    'reader-review.css', 'reader-synthesis.js', 'reader-synthesis.css',
  ];
  const [html, theme, locale, markdownCss, format, formatCss, documents, documentsCss, edit, review, css, synthesis, synthesisCss] =
    await Promise.all(parts.map(file => readFile(join(root, 'src', file), 'utf8')));
  const markdown = await build({
    entryPoints: [join(root, 'src/reader-markdown.js')],
    format: 'iife', globalName: 'readerMarkdown', platform: 'browser', target: 'es2022',
    bundle: true, minify: true, write: false,
  });
  const reader = html.replace('/* reader-markdown */', () => markdown.outputFiles[0].text)
    .replace('/* reader-markdown-css */', () => markdownCss)
    .replace('/* reader-locale */', () => locale)
    .replace('/* reader-format */', () => format)
    .replace('/* reader-format-css */', () => formatCss)
    .replace('/* reader-documents */', () => documents)
    .replace('/* reader-documents-css */', () => documentsCss)
    .replace('/* reader-edit */', () => edit)
    .replace('/* reader-review */', () => review)
    .replace('/* reader-review-css */', () => css)
    .replace('/* reader-synthesis */', () => synthesis)
    .replace('/* reader-synthesis-css */', () => synthesisCss)
    .replace('<script>', () => '<script>\n' + theme)
    .replaceAll('\r\n', '\n');
  const script = reader.split('<script>')[1].split('</script>')[0];
  return reader.replace('@@HASH@@', createHash('sha256').update(script).digest('base64'));
}
