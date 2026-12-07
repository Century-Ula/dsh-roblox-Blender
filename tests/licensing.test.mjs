// Deterministic tests for the offline license tokens (no network, no vendor key).
import { generateKeyPairSync } from 'node:crypto'
import { LICENSE_PUBLIC_KEY, LICENSE_VERSION, machineFingerprint, resolveLicense, signToken, verifyLicense } from '../core/licensing.js'

let pass = 0
let fail = 0
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1
    console.log(`[PASS] ${name}${extra ? `  ${extra}` : ''}`)
  } else {
    fail += 1
    console.log(`[FAIL] ${name}${extra ? `  ${extra}` : ''}`)
  }
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' })
const publicPem = publicKey.export({ format: 'pem', type: 'spki' })
const fp = machineFingerprint()

const base = { v: LICENSE_VERSION, sub: 'Test Customer', plan: 'pro', iat: Date.now(), exp: Date.now() + 86_400_000 }
const good = signToken(base, privatePem)

check('a correctly signed token verifies', verifyLicense(good, { publicKey: publicPem, fingerprint: fp }).valid)
const okPayload = verifyLicense(good, { publicKey: publicPem, fingerprint: fp })
check('it reports the customer and plan', okPayload.payload?.sub === 'Test Customer' && okPayload.payload?.plan === 'pro')
check('no token is reported absent', verifyLicense('', { publicKey: publicPem }).status === 'absent')
check(
  'an unconfigured build reports unlicensed',
  resolveLicense({ config: {}, publicKey: '', fingerprint: fp }).status === 'unlicensed'
)
check('dev default public key is empty', LICENSE_PUBLIC_KEY === '')
check('garbage is malformed', verifyLicense('not-a-token', { publicKey: publicPem }).status === 'malformed')

const tampered = `${good.split('.')[0]}.${Buffer.from('x'.repeat(64)).toString('base64url')}`
check('a tampered signature is rejected', verifyLicense(tampered, { publicKey: publicPem, fingerprint: fp }).status === 'signature')

const expired = signToken({ ...base, exp: Date.now() - 1000 }, privatePem)
check('an expired token is rejected', verifyLicense(expired, { publicKey: publicPem, fingerprint: fp }).status === 'expired')

const bound = signToken({ ...base, fp }, privatePem)
check('a machine-bound token verifies on the right machine', verifyLicense(bound, { publicKey: publicPem, fingerprint: fp }).valid)
check(
  'a machine-bound token fails elsewhere',
  verifyLicense(bound, { publicKey: publicPem, fingerprint: 'ffffffffffffffffffffffffffffffff' }).status === 'wrong-machine'
)

const otherKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' })
check('a token signed by another key fails', verifyLicense(good, { publicKey: otherKey, fingerprint: fp }).status === 'signature')

check(
  'a future token version is unsupported',
  verifyLicense(signToken({ ...base, v: 99 }, privatePem), { publicKey: publicPem, fingerprint: fp }).status === 'unsupported'
)

const configured = resolveLicense({ config: { licenseKey: good }, publicKey: publicPem, fingerprint: fp })
check('resolveLicense picks up config.licenseKey', configured.valid)

console.log(`\n${pass}/${pass + fail} checks passed`)
if (fail > 0) process.exit(1)
