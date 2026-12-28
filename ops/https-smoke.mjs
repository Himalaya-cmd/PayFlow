// Only for the local stack created by lab.mjs.
import { chromium, expect } from '../frontend/node_modules/@playwright/test/index.mjs'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {createHash,X509Certificate} from 'node:crypto'
const cert=new X509Certificate(readFileSync(new URL('secrets/cert',import.meta.url)))
const origin='https://localhost:8443'
const browser=await chromium.launch({args:['--ignore-certificate-errors-spki-list='+createHash('sha256').update(cert.publicKey.export({format:'der',type:'spki'})).digest('base64')],channel:process.env.PAYFLOW_BROWSER||'chrome',headless:true})
try{
 const page=await browser.newPage({})
 page.setDefaultTimeout(30000)
 const errors=[]
 page.on('pageerror',e=>errors.push(e.name))
 const res=await page.goto(origin+'/register')
 expect(res.status()).toBe(200)
 expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
 expect(res.headers()['strict-transport-security']).toBeTruthy()
 expect((await page.goto(origin+'/metrics')).status()).toBe(404)
 await page.goto(origin+'/register')
 const email=randomUUID()+'@example.test'
 await page.getByLabel('Full name',{exact:true}).fill('Drill')
 await page.getByLabel('Email address',{exact:true}).fill(email)
 await page.getByLabel('Password',{exact:true}).fill(randomUUID())
 await page.getByRole('button',{name:'Create account',exact:true}).click()
 await expect(page.getByText('Available balance')).toBeVisible({timeout:30000})
 const cookies=await page.context().cookies()
 expect(cookies.some(c=>c.name.startsWith('__Host-')&&c.httpOnly&&c.secure&&c.sameSite==='Strict'&&c.path==='/')).toBe(true)
 await page.reload()
 await expect(page.getByText('Available balance')).toBeVisible({timeout:30000})
 expect(errors).toEqual([])
 console.log('HTTPS wallet, headers, private metrics boundary, secure cookie and restore passed')
}finally{await browser.close()}
