// Builds the self-contained index.html from template.html + src/.
// Usage: node build.js
//
// There is no embedded word pool any more: the app starts empty and the user
// imports a list (see parseWordList in src/logic.js).

const fs = require('node:fs');

const html = fs
	.readFileSync('template.html', 'utf8')
	.split('/*__LOGIC__*/').join(fs.readFileSync('src/logic.js', 'utf8'))
	.split('/*__APP__*/').join(fs.readFileSync('src/app.js', 'utf8'));

fs.writeFileSync('index.html', html);
console.log(`index.html: ${Math.round(html.length / 1024)} KB`);
