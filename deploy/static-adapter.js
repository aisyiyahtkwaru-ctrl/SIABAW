/* The Pages build supplies only public Supabase configuration. */
window.siabawEdgeRequest=async function(path,options={},client){
  if(path==='/api/auth/supabase-session')return {linked:true};
  if(path==='/api/auth/logout')return null;
  const {data,error}=await client.auth.getSession();
  if(error||!data.session)throw Error('Sesi berakhir. Silakan masuk kembali.');
  const response=await fetch(window.TK_ABA_SUPABASE.url+'/functions/v1/siabaw-api'+path,{
    ...options,headers:{'Content-Type':'application/json',apikey:window.TK_ABA_SUPABASE.key,Authorization:'Bearer '+data.session.access_token,...options.headers},signal:AbortSignal.timeout(30000),
  });
  const body=await response.json().catch(()=>null);
  if(!response.ok)throw Error(body?.error||'Layanan belum dapat dihubungi. Coba kembali.');
  return body;
};
(()=>{
  const cache=new Map();
  async function hydrate(img){
    const path=img.getAttribute('data-private-photo')||img.getAttribute('src');
    if(!/^\/api\/teacher-photos\/[\w-]+\/[a-f0-9]{64}\.(jpeg|png|webp)$/.test(path||''))return;
    if(img.dataset.signingPhoto===path)return;
    img.dataset.signingPhoto=path;
    try{
      const client=window.siabawSupabaseClient;if(!client)return;
      const object=path.slice('/api/teacher-photos/'.length);
      let entry=cache.get(object);
      if(!entry||entry.expires<Date.now()){
        const {data,error}=await client.storage.from('foto-guru').createSignedUrl(object,3600);
        if(error)throw error;entry={url:data.signedUrl,expires:Date.now()+3300000};cache.set(object,entry);
      }
      if(img.isConnected&&(img.getAttribute('data-private-photo')===path||img.getAttribute('src')===path))img.src=entry.url;
    }catch{img.dataset.signingPhoto='';}
  }
  function scan(node){if(node.nodeType!==1)return;if(node.tagName==='IMG')void hydrate(node);node.querySelectorAll?.('img[data-private-photo],img[src^="/api/teacher-photos/"]').forEach(img=>void hydrate(img));}
  new MutationObserver(mutations=>{for(const mutation of mutations){if(mutation.type==='attributes')scan(mutation.target);else mutation.addedNodes.forEach(scan);}}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src','data-private-photo']});
  document.addEventListener('DOMContentLoaded',()=>scan(document.body));
})();
