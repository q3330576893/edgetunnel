'use strict';
const fs = require('node:fs');
const esbuild = require('esbuild');
const [input, output, loader] = process.argv.slice(2);
if (!input || !output || !['js', 'css'].includes(loader)) throw new Error('Usage: minify.cjs input output js|css');
// Transform only: no bundling, module wrapper, identifier changes, syntax rewrites,
// tree shaking or top-level removal. HTML onclick/global bridges keep their names.
const result = esbuild.transformSync(fs.readFileSync(input, 'utf8'), {
  loader,
  minifyWhitespace: true,
  minifySyntax: false,
  minifyIdentifiers: false,
  treeShaking: false,
  charset: 'utf8',
  legalComments: 'inline',
  sourcemap: false,
  sourcefile: input
});
fs.writeFileSync(output, result.code);
