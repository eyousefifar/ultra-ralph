import fs from 'node:fs'

const inputs = JSON.parse(process.env.ULTRA_INPUTS_JSON ?? '{}')
const textPath = inputs.text
if (typeof textPath !== 'string') {
  console.error('missing text input')
  process.exit(1)
}
const text = fs.readFileSync(textPath, 'utf8')
const words = text.trim() === '' ? 0 : text.trim().split(/\s+/u).length
const stats = {
  words,
  characters: [...text].length,
  nonWhitespace: [...text].filter((char) => !/\s/u.test(char)).length,
}
fs.writeFileSync('stats.json', `${JSON.stringify(stats, null, 2)}\n`, 'utf8')
console.log(`counted ${stats.words} words`)
