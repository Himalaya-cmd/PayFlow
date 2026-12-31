// Pipe to node inside the local API container on the marked drill only.
const fs=require('node:fs')
const assert=require('node:assert/strict')
assert.equal(process.env.PAYFLOW_DISPOSABLE,'payflow-m6-drill')
process.env.DB_PASSWORD=fs.readFileSync('/run/secrets/DB_PASSWORD','utf8').trim()
const {withTransaction,closePool}=require('./dist/shared/database/index.js')
const {queueHealth,disconnectRedis,redisStats}=require('./dist/shared/redis.js')
async function measure(){
 await withTransaction(async c=>{
 await c.query('SET LOCAL ROLE payflow_review')
 const read=async()=> (await c.query('SELECT * FROM review_health')).rows[0]
 const check=JSON.stringify(await read())
 const sample=async(fn)=>{
 const values=[]
 for(let i=0;i<100;i++){
 const before=performance.now()
 const result=await fn()
 values.push(performance.now()-before)
 assert.deepEqual(JSON.parse(JSON.stringify(result)),JSON.parse(check))
 }
 values.sort((a,b)=>a-b)
 return {p50:values[49],p95:values[94],p99:values[98]}
 }
 const postgres=await sample(read)
 await queueHealth(read)
 const cached=await sample(()=>queueHealth(read))
 console.log(JSON.stringify({postgres,cached,redisStats}))
 })
}
measure().finally(()=>{disconnectRedis();return closePool()})
