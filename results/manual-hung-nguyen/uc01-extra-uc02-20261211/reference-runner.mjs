import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire('/app/package.json'),{Pool}=require('pg');
const pool=new Pool({connectionString:process.env.AGENT_RO_DATABASE_URL,max:1});
const dir='/tmp/qa-reference',files=['std-metric','std-sheet','hard','repair','uc02-01','uc02-02'];
const client=await pool.connect();
try {
 await client.query('BEGIN READ ONLY');
 await client.query("SET LOCAL statement_timeout = '30s'");
 const identity=await client.query("SELECT current_user, current_setting('transaction_read_only') AS read_only, current_database()");
 fs.writeFileSync(dir+'/connection.json',JSON.stringify(identity.rows[0],null,2));
 for(const name of files){
   const sql=fs.readFileSync(dir+'/'+name+'.sql','utf8');
   try {
     await client.query('SAVEPOINT one_query');
     const result=await client.query(sql);
     fs.writeFileSync(dir+'/'+name+'.json',JSON.stringify({query:name,rows:result.rows,rowCount:result.rowCount},null,2));
     await client.query('RELEASE SAVEPOINT one_query');
     console.log(name+': '+result.rowCount+' rows');
   } catch(e) {
     await client.query('ROLLBACK TO SAVEPOINT one_query');
     fs.writeFileSync(dir+'/'+name+'.error.json',JSON.stringify({message:e.message,code:e.code},null,2));
     console.log(name+': ERROR '+e.code+' '+e.message);
   }
 }
 await client.query('ROLLBACK');
} finally {client.release();await pool.end()}
