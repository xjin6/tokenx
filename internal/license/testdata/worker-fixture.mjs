// Isolated protocol oracle: run the unchanged production Worker against an
// in-memory SQLite binding and mocked GitHub, never a production endpoint.
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import worker from '../../../services/cloudflare/src/worker.js';
const db=new DatabaseSync(':memory:');
const migrationDir=new URL('../../../services/cloudflare/migrations/',import.meta.url);
for(const name of readdirSync(migrationDir).filter(name=>name.endsWith('.sql')).sort())db.exec(readFileSync(new URL(name,migrationDir),'utf8'));
function prepare(sql,args=[]){
 return {
  bind(...values){return prepare(sql,values)},
  async first(){return db.prepare(sql).get(...args)||null},
  async all(){return {results:db.prepare(sql).all(...args)}},
  async run(){return this.execute()},
  execute(){
   if(/^\s*SELECT\b/i.test(sql))return {results:db.prepare(sql).all(...args),meta:{changes:0}};
   return {results:[],meta:{changes:Number(db.prepare(sql).run(...args).changes)}};
  }
 };
}
const DB={prepare,async batch(statements){db.exec('BEGIN');try{const results=statements.map(statement=>statement.execute());db.exec('COMMIT');return results}catch(error){db.exec('ROLLBACK');throw error}}};
const env={DB,ADMIN_SECRET:'native-admin-test-'.repeat(4),LICENSE_SECRET:'native-license-test-'.repeat(4),SESSION_SECRET:'native-session-test-'.repeat(4),COPILOT_GITHUB_TOKEN:'native-github-mock-only'};
globalThis.fetch=async input=>{const url=String(input);if(url==='https://api.github.com/copilot_internal/v2/token')return Response.json({token:'native-copilot-mock-only',expires_at:Math.floor(Date.now()/1000)+1800});throw Error('Network forbidden in native test: '+url)};
const issuedResponse=await worker.fetch(new Request('https://test.invalid/admin/api/licenses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.ADMIN_SECRET},body:JSON.stringify({note:'Native local protocol test',deviceLimit:2,quotaMode:'credits',creditLimit:1000,services:{codex:true,claude:true,grok:false}})}),env);
const issued=await issuedResponse.json();
if(issuedResponse.status!==201||!issued.codes?.[0])throw Error('Fixture issuance failed '+JSON.stringify(issued));
const server=http.createServer(async(req,res)=>{
 try{
  if(req.url==='/__state'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({totals:db.prepare('SELECT * FROM license_credit_totals').all(),devices:db.prepare('SELECT COUNT(*) AS n FROM license_devices').get().n,batches:db.prepare('SELECT COUNT(*) AS n FROM license_credit_batches').get().n,batchIds:db.prepare('SELECT batch_id FROM license_credit_batches').all()}));return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const request=new Request('https://test.invalid'+req.url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})});
  const response=await worker.fetch(request,env);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch(error){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'fixture_failed',message:error.message}))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
process.stdout.write(JSON.stringify({url:'http://127.0.0.1:'+server.address().port,code:issued.codes[0].code,id:issued.codes[0].id})+'\n');
