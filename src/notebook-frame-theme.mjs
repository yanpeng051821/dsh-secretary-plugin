// Also injected in the reader before hashing its inline script.
window.addEventListener('message',event=>{
  if(event.source!==parent||event.data?.kind!=='notebook-theme')return;
  const style=document.documentElement.style;
  for(const [key,value] of Object.entries(event.data.values??{})){
    if(typeof value!=='string'||value.length>512)continue;
    if(key==='--notebook-font'||(/^--dsw-alias-[a-z0-9-]+$/.test(key)&&CSS.supports('color',value)))
      style.setProperty(key,value);
  }
});
