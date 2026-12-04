// Builds the self-contained index.html from template.html + src/ + words.csv.
// Usage: node build.js

const fs = require('node:fs');

const PKNOWN_MIN = 0.9;

const excluded = new Set(
	fs.readFileSync('excluded-words.txt', 'utf8')
		.split('\n')
		.map((line) => line.split('#')[0].trim())
		.filter(Boolean)
);

const rows = fs.readFileSync('words.csv', 'utf8').trim().split('\n').slice(1);
const lines = [];
let excludedHits = 0;
for (const row of rows) {
	const [word, pknown, zipf] = row.split(',');
	if (Number(pknown) < PKNOWN_MIN) continue;
	if (excluded.has(word)) { excludedHits++; continue; }
	if (/[`\\$<>&"']/.test(word)) continue; // keep the embedded template literal / HTML safe
	lines.push(`${word} ${zipf}`);
}
if (excludedHits < excluded.size) {
	console.warn(`warning: ${excluded.size - excludedHits} excluded-words.txt entries not found in the pool`);
}

const html = fs
	.readFileSync('template.html', 'utf8')
	.split('/*__DATA__*/').join(lines.join('\n'))
	.split('/*__LOGIC__*/').join(fs.readFileSync('src/logic.js', 'utf8'))
	.split('/*__APP__*/').join(fs.readFileSync('src/app.js', 'utf8'));

fs.writeFileSync('index.html', html);
console.log(`index.html: ${lines.length} words, ${Math.round(html.length / 1024)} KB`);
