import { createPrivateKey, createPublicKey, generateKeyPairSync, createHash } from 'node:crypto'

export function privateIdentity(pem) {
  const key=createPrivateKey(pem)
  return key.asymmetricKeyType==='ed25519' ? key : null
}
export function newIdentity() {
  const key=generateKeyPairSync('ed25519').privateKey
  return {key,pem:key.export({type:'pkcs8',format:'pem'}).toString()}
}
export function identityInfo(key) {
  const der=createPublicKey(key).export({type:'spki',format:'der'})
  return {publicKey:der.toString('base64'),fingerprint:createHash('sha256').update(der).digest('hex')}
}
