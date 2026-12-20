// Only the catalog can address these stores. Keep each well below 1 GB,
// even if one project is assigned the whole account budget.
const perStore=900_000_000;
export function selectStore(sizes,bytes) {
  for (let slot=1;slot<=6;slot++) {
    if ((sizes.get(slot)||0)+bytes<=perStore) return slot;
  }
  throw new Response(null,{status:507});
}

export function readChunks(sql,id,kind) {
  const parts=sql.exec('SELECT data FROM files WHERE photo=? AND kind=? ORDER BY part',id,kind);
  const buffers=Array.from(parts,row=>row.data);
  return buffers.length ? new Blob(buffers) : null;
}

export async function fileRequest(ctx,req) {
  const sql=ctx.storage.sql;
  const match=/^\/([a-f0-9-]{36})(?:\/(original|view|thumb))?$/.exec(new URL(req.url).pathname);
  if (!match) return new Response(null,{status:404});
  const [,id,kind]=match;
  sql.exec(`CREATE TABLE IF NOT EXISTS files (
    photo TEXT NOT NULL, kind TEXT NOT NULL, part INTEGER NOT NULL,
    data BLOB NOT NULL, PRIMARY KEY (photo,kind,part)
  ) WITHOUT ROWID`);
  if (req.method==='DELETE' && !kind) {
    sql.exec('DELETE FROM files WHERE photo=?',id);
    return new Response(null,{status:204});
  }
  if (req.method==='GET' && kind) {
    const file=readChunks(sql,id,kind);
    return new Response(file,{status:file?200:404});
  }
  if (req.method!=='PUT' || kind) return new Response(null,{status:405});
  const sizes=req.headers.get('X-File-Sizes')?.split(',').map(Number);
  if (sizes?.length!==3 || sizes.some(n=>!Number.isSafeInteger(n)||n<=0)) return new Response(null,{status:400});
  const bundle=new Uint8Array(await req.arrayBuffer());
  if (sizes.reduce((n,size)=>n+size,0)!==bundle.length) return new Response(null,{status:400});
  ctx.storage.transactionSync(()=>{
    let start=0;
    for(const [i,name] of ['original','view','thumb'].entries()) {
      const end=start+sizes[i];
      let part=0;
      while(start<end) {
        const next=Math.min(start+1_000_000,end);
        sql.exec('INSERT INTO files VALUES (?,?,?,?)',id,name,part++,bundle.slice(start,next).buffer);
        start=next;
      }
    }
    if (sql.databaseSize>980_000_000) throw new Response(null,{status:507});
  });
  return new Response(null,{status:201});
}
