// Legger filene programmet trenger i dist/, som Tauri bygger fra. Bibliotekene hentes fra node_modules til vendor/.
const fs = require('fs');
const path = require('path');

const sti = (...deler) => path.join(__dirname, ...deler);

const SIDEFILER = ['index.html', 'sprak.js', 'renderer.js', 'styles.css', 'changelog.json'];

// --watch: kjøres av «tauri dev» (beforeDevCommand). Kopierer filene til dist/ når de endres, og Tauri laster siden
// på nytt når dist/ endres.
if (process.argv.includes('--watch')) {
    const ventende = {};
    const kopier = fil => {
        try {
            const ny = fs.readFileSync(sti(fil));
            if (ny.length === 0 || ny.equals(fs.readFileSync(sti('dist', fil)))) return;
            fs.writeFileSync(sti('dist', fil), ny);
            console.log(`Oppdaterte ${fil}`);
        } catch (e) { console.error(`Kunne ikke kopiere ${fil}: ${e.message}`); }
    };
    fs.watch(__dirname, (_, fil) => {
        if (!SIDEFILER.includes(fil)) return;
        // En lagring gir gjerne flere varsler på rad.
        clearTimeout(ventende[fil]);
        ventende[fil] = setTimeout(kopier, 100, fil);
    });
    return;
}

const BIBLIOTEK = {
    'quill.js': 'quill/dist/quill.js',
    'quill.snow.css': 'quill/dist/quill.snow.css',
    'html2canvas.min.js': 'html2canvas/dist/html2canvas.min.js',
    // KaTeX viser formlene, MathLive er skrivefeltet. Begge bruker skriftene til KaTeX.
    'katex.min.js': 'katex/dist/katex.min.js',
    'katex.min.css': 'katex/dist/katex.min.css',
    'mathlive.min.js': 'mathlive/mathlive.min.js'
};

// vendor/ ligger i git, så det går også uten node_modules.
for (const [fil, kilde] of Object.entries(BIBLIOTEK)) {
    if (fs.existsSync(sti('node_modules', kilde))) fs.copyFileSync(sti('node_modules', kilde), sti('vendor', fil));
}
const katexSkrifter = sti('node_modules', 'katex', 'dist', 'fonts');
if (fs.existsSync(katexSkrifter)) {
    fs.readdirSync(katexSkrifter).filter(f => f.endsWith('.woff2'))
        .forEach(f => fs.copyFileSync(path.join(katexSkrifter, f), sti('vendor', 'fonts', f)));
}

fs.rmSync(sti('dist'), { recursive: true, force: true });
[...SIDEFILER, 'vendor'].forEach(navn => {
    fs.cpSync(sti(navn), sti('dist', navn), { recursive: true });
});

console.log('dist/ er klargjort.');
