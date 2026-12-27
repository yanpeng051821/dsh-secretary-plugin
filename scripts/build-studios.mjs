import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function buildStudio(root,mode){
  const entry = `import { start } from './studio-shell.mjs';import { mount } from './studio-`.concat(mode,`.mjs';start(mount);`);
  const result=await build({
    stdin:{contents:entry,resolveDir:join(root,'src')},write:false,bundle:true,
    format:'iife',platform:'browser',target:'es2022',minify:true,legalComments:'eof',
    define:{'process.env.NODE_ENV':'"production"'},outfile:join(root,'dist',mode+'.js'),
    loader:{'.woff':'dataurl','.woff2':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl'}
  });
  const script=result.outputFiles.find(f=>f.path.endsWith('.js')).text.replaceAll('\r\n','\n');
  const css=result.outputFiles.find(f=>f.path.endsWith('.css'))?.text??'';
  if(/<\/script/i.test(script)||/<\/style/i.test(css))throw new Error('Editor inline asset must be escaped');
  const hash=createHash('sha256').update(script).digest('base64');
  const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
   '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'sha256-'+hash+'\'; img-src data: blob:; font-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
   '<style>'+css+'html,body,#editor{margin:0;width:100%;height:100%;overflow:hidden}body{font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;color:#222b28;background:#fff}</style></head>'+
   '<body><div id="editor"></div><script>'+script+'</script></body></html>';
  await writeFile(join(root,'dist','studio-'+mode+'.html'),html);
}
