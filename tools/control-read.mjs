import { request } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const execute=promisify(execFile)
const windowsAcl = [
  '$acl=Get-Acl -LiteralPath $env:FARLANTERN_OWNER_FILE',
  '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  '$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value',
  'if ($owner -ne $sid) { exit 15 }',
  '$allowed=@($sid,"S-1-5-18","S-1-5-32-544")',
  '$rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])',
  'foreach ($rule in $rules) { if ($rule.AccessControlType -eq "Allow" -and $rule.IdentityReference.Value -notin $allowed) { exit 16 } }',
  'exit 0'
].join('; ')
async function checkWindowsAcl(file) {
  const system=process.env.SystemRoot
  if (!system || !isAbsolute(system)) throw Error('windows-system-path-required')
  await execute(join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',windowsAcl],
    {timeout:3000,maxBuffer:8192,windowsHide:true,env:{...process.env,FARLANTERN_OWNER_FILE:file}})
}

export const count = value => Number.isSafeInteger(value) && value >= 0
export const delay = ms => new Promise(resolve => setTimeout(resolve,ms))
export function revision(facts) {
  const hex=createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0,32)
  return hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5')
}
export function localUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash)
    throw Error('local-owner-route-required')
  return url
}
export async function readOwnerPath(file,{privateFile=false,max=65_536}={}) {
  if (typeof file !== 'string' || !isAbsolute(file)) throw Error('absolute-owner-path-required')
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > max ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & (privateFile ? 0o077 : 0o022))))
    throw Error('untrusted-owner-file')
  if (process.platform === 'win32' && privateFile) await checkWindowsAcl(file)
  return readFile(file)
}
export function jsonAt(address,{body,token,ms=3000}={}) {
  const url = localUrl(address)
  return new Promise((resolve,reject)=>{
    const encoded = body === undefined ? undefined : JSON.stringify(body)
    const req = request(url,{agent:false,method:encoded ? 'POST' : 'GET',signal:AbortSignal.timeout(ms),
      headers:{accept:'application/json',...(token && {authorization:'Bearer '+token}),
        ...(encoded && {'content-type':'application/json','content-length':Buffer.byteLength(encoded)})}}, async res=>{
      try {
        if (res.statusCode < 200 || res.statusCode >= 300 && res.statusCode < 400) throw Error('invalid-owner-response')
        let bytes=0
        const chunks=[]
        for await(const chunk of res) {
          bytes+=chunk.length
          if(bytes>96_000) throw Error('owner-response-too-large')
          chunks.push(chunk)
        }
        resolve({status:res.statusCode,value:JSON.parse(Buffer.concat(chunks).toString('utf8'))})
      } catch(error) { res.destroy(); reject(error) }
    })
    req.once('error',reject)
    req.end(encoded)
  })
}
