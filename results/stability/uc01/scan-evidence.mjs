import fs from 'node:fs';
import path from 'node:path';
const env=fs.readFileSync('.env','utf8'),secrets=env.split(/\r?\n/).flatMap(l=>{const m=l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/);if(!m||!/(KEY|TOKEN|SECRET|PASSWORD)/i.test(m[1]))return [];const v=m[2].trim().replace(/^["']|["']$/g,'');return v.length>=8?[v]:[]});
const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,phone=/(?<!\d|\d[.,\-/])(?:0(?:3|5|7|8|9)(?:[\s.\-]?\d){8}|02\d(?:[\s.\-]?\d){7,9}|\+84(?:[\s.\-]?\d){8,10})\b/,email=/\S+@\S+\.\S+/;
for(const n of process.argv.slice(2)){
 const base='results/stability/uc01/attempt-'+n,issues=[];let count=0;
 function visit(p){for(const ent of fs.readdirSync(p,{withFileTypes:true})){let f=path.join(p,ent.name);if(ent.isDirectory())visit(f);else if(/\.(jsonl|json|log)$/.test(ent.name)){count++;let s=fs.readFileSync(f,'utf8'),x=s.replace(uuid,'<uuid>');let hit={file:f,pii:phone.test(x)||email.test(x),secret:secrets.some(v=>s.includes(v)),bearer:/Bearer\s+\S+/i.test(s),dsn:/postgres(?:ql)?:\/\/[^\s"']+/i.test(s)};if(hit.pii||hit.secret||hit.bearer||hit.dsn)issues.push(hit)}}}
 visit(base);let result={attempt:Number(n),filesScanned:count,issues};fs.writeFileSync(path.join(base,'evidence-scan.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}
