export function privateIdentity(pem: string): object | null
export function newIdentity(): {key:object;pem:string}
export function identityInfo(key: object): {publicKey:string;fingerprint:string}
