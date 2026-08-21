const input = await Bun.stdin.text()
const password = input.replace(/(?:\r?\n)+$/, '')

if (!password) {
  console.error('No password received on stdin.')
  process.exit(1)
}

const hash = await Bun.password.hash(password, { algorithm: 'argon2id' })
console.log(hash)
