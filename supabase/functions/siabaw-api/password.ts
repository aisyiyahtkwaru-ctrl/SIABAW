import { argon2id } from 'npm:hash-wasm@4.12.0';
export const hashPassword=(password:string)=>argon2id({password,salt:crypto.getRandomValues(new Uint8Array(16)),parallelism:1,iterations:3,memorySize:19456,hashLength:32,outputType:'encoded'});
