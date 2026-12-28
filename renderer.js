// Fast bredde på ukeplankortet i PDF-eksporten. Må holdes i synk med
// --ukeplan-kortbredde i styles.css slik at skjerm-snapshot og PDF blir like.
const UKEPLAN_KORTBREDDE = 1137;

// Ikonene ligger som <symbol id="i-…"> øverst i index.html.
function ikon(navn, klasse = '') {
    return `<svg class="i ${klasse}" aria-hidden="true"><use href="#i-${navn}"/></svg>`;
}

/* ---------- Uker (ISO) ----------
   Et år har 52 eller 53 uker, og dagene rundt nyttår kan høre til en uke i nabo-året. Regn derfor alltid
   med uke og år sammen. */
function isoUke(dato = new Date()) {
    const t = new Date(Date.UTC(dato.getFullYear(), dato.getMonth(), dato.getDate()));
    t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
    const aar = t.getUTCFullYear();
    return { uke: Math.ceil(((t - Date.UTC(aar, 0, 1)) / 86400000 + 1) / 7), aar };
}

function ukerIAar(aar) { return isoUke(new Date(aar, 11, 28)).uke; }

function mandagIUke(uke, aar) {
    const d = new Date(aar, 0, 4);
    d.setDate(4 - (d.getDay() + 6) % 7 + (uke - 1) * 7);
    return d;
}

function flyttUke(uke, aar, delta) {
    const d = mandagIUke(uke, aar);
    d.setDate(d.getDate() + delta * 7);
    return isoUke(d);
}

// Skoleåret går fra uke 31 til og med uke 30 året etter. Skoleår skrives «2026/2027».
function skoleaarForUke(uke, aar) { const start = uke >= 31 ? aar : aar - 1; return `${start}/${start + 1}`; }
function ukerISkoleaar(skoleaar) {
    const start = parseInt(skoleaar), uker = [];
    for (let u = 31; u <= ukerIAar(start); u++) uker.push([u, start]);
    for (let u = 1; u <= 30; u++) uker.push([u, start + 1]);
    return uker;
}

// «18.–22. jan» (mandag til fredag)
function ukeDatoer(uke, aar, sluttUke = uke, sprak = appSprak, format = { day: 'numeric', month: 'short' }, sluttAar = aar) {
    const a = mandagIUke(uke, aar), b = mandagIUke(sluttUke, sluttAar);
    b.setDate(b.getDate() + 4);
    const dato = new Intl.DateTimeFormat(SPRAK[sprak].locale, format);
    // Går uka over nyttår, legger formatRange til årstall. Det er det ikke plass til i den korte utgaven.
    const tekst = format.year || a.getFullYear() === b.getFullYear() ? dato.formatRange(a, b) : `${dato.format(a)}–${dato.format(b)}`;
    return tekst.replace(/(\p{L})\./gu, '$1');   // «jan.» → «jan»
}

async function invokeCommand(cmd, args) {
    return await window.__TAURI__.core.invoke(cmd, args);
}

// Bytter man fag, uke eller visning raskt, kan et tidligere kall bli ferdig sist. Funksjoner som venter på
// databasen, henter derfor en «gjelder»-sjekk ved start og stopper når en nyere kjøring har tatt over.
const sisteKjoring = {};
function nyKjoring(navn) {
    const nr = sisteKjoring[navn] = (sisteKjoring[navn] || 0) + 1;
    return () => sisteKjoring[navn] === nr;
}

function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    // Ett varsel om gangen, så de ikke stabler seg over knappene. En feilmelding får stå tiden ut.
    container.querySelectorAll('.toast').forEach(t => {
        if (!t.classList.contains('toast-error') || t.textContent === message) t.remove();
    });
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' toast-error' : '');
    toast.innerHTML = ikon(isError ? 'warn' : 'ok') + '<span></span>';
    toast.lastChild.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('toast-visible'));
    setTimeout(() => {
        toast.classList.remove('toast-visible');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// Spør brukeren i en dialog midt i vinduet. Svarer true/false, eller teksten i feltet når `felt` er oppgitt
// (null hvis man avbryter).
function spor({ tittel, tekst = '', ok = 'OK', avbryt = t('Avbryt'), farlig = false, felt }) {
    const d = document.getElementById('sporsmal'), inn = document.getElementById('sporsmal-felt'), okBtn = document.getElementById('sporsmal-ok');
    const medFelt = felt !== undefined;
    document.getElementById('sporsmal-tittel').textContent = tittel;
    document.getElementById('sporsmal-tekst').textContent = tekst;
    inn.hidden = !medFelt;
    inn.value = felt || '';
    okBtn.textContent = ok;
    document.getElementById('sporsmal-avbryt').textContent = avbryt;
    okBtn.className = farlig ? 'btn btn-danger' : 'btn btn-primary';
    d.returnValue = '';
    d.showModal();
    if (medFelt) inn.select();
    else document.getElementById('sporsmal-avbryt').focus();
    return new Promise(svar => d.addEventListener('close', () => {
        const ja = d.returnValue === 'ok';
        svar(medFelt ? (ja ? inn.value.trim() : null) : ja);
    }, { once: true }));
}
document.getElementById('sporsmal-avbryt').addEventListener('click', () => document.getElementById('sporsmal').close());
// Escape skal bare lukke spørsmålet, ikke dialogen under.
document.getElementById('sporsmal').addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });

// ---------- Hoverbokser ----------
// Alt som har title, får programmets egen boks i stedet for den fra Windows. Teksten flyttes til data-tips idet
// man peker, så resten av koden kan sette title som vanlig.
(() => {
    const boks = document.createElement('div');
    boks.id = 'tips';
    boks.setAttribute('role', 'tooltip');
    boks.popover = 'manual';   // legger boksen foran åpne dialoger også
    document.body.appendChild(boks);
    let eier = null, ventetid = null, sistSkjult = 0;

    const skjul = () => {
        clearTimeout(ventetid);
        if (boks.matches(':popover-open')) { boks.hidePopover(); sistSkjult = Date.now(); }
    };
    const vis = () => {
        if (!eier || !eier.isConnected) return;
        boks.textContent = eier.dataset.tips;
        boks.showPopover();
        const e = eier.getBoundingClientRect(), b = boks.getBoundingClientRect();
        const under = e.bottom + 7 + b.height <= innerHeight - 4;
        boks.style.left = `${Math.max(6, Math.min(e.left + e.width / 2 - b.width / 2, innerWidth - b.width - 6))}px`;
        boks.style.top = `${under ? e.bottom + 7 : e.top - b.height - 7}px`;
    };
    const start = (maal) => {
        const el = maal.closest?.('[title], [data-tips]') || null;
        if (el?.title) {
            el.dataset.tips = el.title;
            if (!el.getAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', el.title);
            el.removeAttribute('title');
        }
        if (el === eier) return;
        skjul();
        eier = el;
        if (!el) return;
        // Et navn som allerede står fullt synlig på knappen, trenger ingen boks.
        if (el.dataset.tips === el.textContent.trim() && el.scrollWidth <= el.clientWidth) return;
        ventetid = setTimeout(vis, Date.now() - sistSkjult < 300 ? 60 : 450);
    };
    document.addEventListener('mouseover', (e) => start(e.target));
    document.addEventListener('focusin', (e) => { if (e.target.matches('button:focus-visible, a:focus-visible')) start(e.target); });
    document.addEventListener('focusout', skjul);
    document.documentElement.addEventListener('mouseleave', () => { skjul(); eier = null; });
    ['mousedown', 'keydown', 'wheel'].forEach(t => document.addEventListener(t, skjul, { capture: true, passive: true }));
    window.addEventListener('blur', skjul);
})();

// Navnet i toppmenyen glinser med ujevne mellomrom.
(() => {
    const navn = document.querySelector('.head .navn');
    const glins = () => {
        navn.classList.add('glinser');
        setTimeout(glins, 6000 + Math.random() * 14000);
    };
    navn.lastElementChild.addEventListener('animationend', () => navn.classList.remove('glinser'));
    setTimeout(glins, 2000);
})();

let autoSaveTimer = null;
let isLoadingData = false;
let currentSchoolYear = "";
let activeEditorFag = null;
let activeEditorUke = null;
let activeEditorAar = null;
let isEditorDirty = false;
let lagringFeilet = false;
// Periodeplan med egne bokser per uke: { fag, aar, fra, til } mens den er aktiv.
let stabelState = null;
const ENKELTUKE_KNAPPER = ['sist-uke-btn', 'share-btn', 'import-modal-btn', 'nullstill-uke-btn'];
let stabelRader = [];   // { uke, aar, tema, quillAkt, quillKrav, dirty } per synlig ukerad

// Små brukervalg (periodeplanens uker, sist brukte fag) speilet fra databasetabellen «innstillinger».
// Ligger i databasen, ikke localStorage: appen avsluttes med app.exit() og localStorage i webviewen
// skrives forsinket til disk, så et valg rett før lukking gikk tapt.
let innstillinger = {};

async function settInnstilling(nokkel, verdi) {
    innstillinger[nokkel] = verdi;
    try { await invokeCommand('lagre_innstilling', { nokkel, verdi }); } catch (e) { console.error('Kunne ikke lagre innstilling:', e); }
}

async function fjernInnstilling(nokkel) {
    delete innstillinger[nokkel];
    try { await invokeCommand('slett_innstilling', { nokkel }); } catch (e) { console.error('Kunne ikke slette innstilling:', e); }
}

// Venter på lagringen som er i gang, og lagrer resten. Svarer false når noe ikke lot seg lagre.
async function lagreUtestaende() {
    await lagringIGang;
    while (activeEditorFag && (autoSaveTimer || isEditorDirty)) {
        if (!await utførLagring(true)) return false;
    }
    return true;
}

async function lastInnstillinger() {
    try { innstillinger = (await invokeCommand('hent_innstillinger')) || {}; } catch (e) { innstillinger = {}; }
}

document.getElementById('min-btn').addEventListener('click', () => invokeCommand('app_minimize'));
document.getElementById('max-btn').addEventListener('click', () => invokeCommand('app_maximize'));
document.getElementById('close-btn').addEventListener('click', async () => {
    if (await lagreUtestaende() || await spor({ tittel: t('Lukke uten å lagre?'), tekst: t('Det siste du skrev er ikke lagret.'), ok: t('Lukk likevel'), farlig: true })) invokeCommand('app_close');
});

/* ---------- Skoleår ---------- */
function getInitialSchoolYear() {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    return month >= 7 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
}

function initSchoolYears() {
    let storedYears = JSON.parse(localStorage.getItem('availableSchoolYears'));
    const initialYear = getInitialSchoolYear();

    if (!storedYears || storedYears.length === 0) {
        storedYears = [initialYear];
        localStorage.setItem('availableSchoolYears', JSON.stringify(storedYears));
    }

    const savedSelected = localStorage.getItem('skoleaar');
    if (savedSelected && storedYears.includes(savedSelected)) {
        currentSchoolYear = savedSelected;
    } else {
        currentSchoolYear = initialYear;
        if (!storedYears.includes(initialYear)) {
            storedYears.push(initialYear);
            storedYears.sort();
            localStorage.setItem('availableSchoolYears', JSON.stringify(storedYears));
        }
    }
    populateSchoolYearDropdown(storedYears);
}

function populateSchoolYearDropdown(years) {
    const sel = document.getElementById('setting-skoleaar');
    sel.innerHTML = '';
    years.sort();
    years.forEach(y => {
        const opt = document.createElement('option');
        opt.value = y;
        opt.textContent = y;
        sel.appendChild(opt);
    });
    sel.value = currentSchoolYear;
    sel.onchange = async () => {
        currentSchoolYear = sel.value;
        localStorage.setItem('skoleaar', currentSchoolYear);
        loadSettings();
    };
}

window.opprettNyttSkoleaar = function () {
    let storedYears = JSON.parse(localStorage.getItem('availableSchoolYears')) || [];
    storedYears.sort();
    const lastYear = storedYears[storedYears.length - 1];

    const parts = lastYear.split('/');
    const startYear = parseInt(parts[0]);
    const nextYearString = `${startYear + 1}/${startYear + 2}`;

    const status = document.getElementById('school-year-status');

    if (!storedYears.includes(nextYearString)) {
        storedYears.push(nextYearString);
        localStorage.setItem('availableSchoolYears', JSON.stringify(storedYears));
        populateSchoolYearDropdown(storedYears);

        const sel = document.getElementById('setting-skoleaar');
        sel.value = nextYearString;
        sel.onchange();

        status.textContent = t('Opprettet!');
        status.className = 'status status-ok';
    } else {
        status.textContent = t('Finnes allerede.');
        status.className = 'status status-feil';
    }
    setTimeout(() => status.textContent = "", 3000);
};

/* ---------- Database ---------- */
let dbSti = '';
function dbIOneDrive() { return /onedrive/i.test(dbSti); }

async function updateDbPathDisplay() {
    const el = document.getElementById('current-db-path');
    try {
        dbSti = (await invokeCommand('get_db_path')) || '';
        el.textContent = dbSti || t('Ukjent');
    } catch (e) {
        console.error("Feil ved henting av database-sti:", e);
        el.textContent = t('Feil ved tilkobling til database');
        return;
    }
    const plassering = document.getElementById('db-plassering');
    plassering.innerHTML = dbIOneDrive()
        ? ikon('cloud') + t('Ukeplanene ligger i OneDrive')
        : ikon('pc') + t('Ukeplanene ligger ikke i OneDrive. Krasjer PC-en, kan de bli borte.');
    settLagretStatus('ok');
}

// Statuslinja under arket i Planlegger.
function settLagretStatus(status) {
    const el = document.getElementById('lagret-status');
    el.classList.toggle('feil', status === 'feil');
    // Kalles for hvert tastetrykk. Står «Lagrer» der allerede, får prikkene gå i fred.
    if (status === 'venter' && el.classList.contains('venter')) return;
    el.classList.toggle('venter', status === 'venter');
    el.innerHTML = status === 'venter' ? `<span>${t('Lagrer')}<span class="prikker" aria-hidden="true">...</span></span>`
        : status === 'feil' ? ikon('warn') + t('Ikke lagret')
        : ikon('ok') + t('Lagret');
    // Hvor det er lagret, står bare i hoverboksen.
    delete el.dataset.tips;
    el.title = status === 'ok' ? (dbIOneDrive() ? t('Lagret i OneDrive') : t('Lagret på denne PC-en')) : '';
}

async function byttDatabase(dialog, kommando) {
    const status = document.getElementById('db-status');
    status.className = 'status';
    status.textContent = t('Velg fil …');
    const path = await invokeCommand(dialog, { tittel: t('Opprett ny database') });
    if (!path) { status.textContent = ''; return; }
    status.textContent = t('Et øyeblikk …');
    try {
        await invokeCommand(kommando, { path });
        location.reload();
    } catch (e) {
        console.error(e);
        status.textContent = t('Feil: {feil}', { feil: t(String(e)) });
        status.className = 'status status-feil';
    }
}
document.getElementById('db-velg-btn').addEventListener('click', () => byttDatabase('open_db_dialog', 'set_db_path'));
document.getElementById('db-ny-btn').addEventListener('click', () => byttDatabase('save_db_dialog', 'set_db_path'));
document.getElementById('db-flytt-btn').addEventListener('click', () => byttDatabase('save_db_dialog', 'move_db'));

// Quill godtar «khanacademy.org» som relativ lenke (den får appens protokoll). Legg derfor til https://
// (eller mailto: for e-postadresser) før Quill sjekker og lagrer adressen.
const QuillLenke = Quill.import('formats/link');
const quillLenkeSanitize = QuillLenke.sanitize;
QuillLenke.sanitize = function (url) { return quillLenkeSanitize.call(this, normaliserLenkeUrl(url)); };

// ---------- Matematikk ----------
// En formel lagres som <span class="ql-formula" data-value="LaTeX"></span>, og tegnes med KaTeX når den vises.
function formelHtml(latex, streng = false) {
    return katex.renderToString('\\displaystyle ' + latex, {
        output: 'html', throwOnError: streng, strict: false,
        // Kommandoer MathLive skriver, som KaTeX ikke kjenner.
        macros: { '\\differentialD': '\\mathrm{d}', '\\exponentialE': 'e', '\\imaginaryI': 'i', '\\mleft': '\\left', '\\mright': '\\right' }
    });
}

const QuillEmbed = Quill.import('blots/embed');
class FormelBlot extends QuillEmbed {
    static create(latex) {
        const node = super.create(latex);
        node.setAttribute('data-value', latex);
        return node;
    }
    static value(node) { return node.getAttribute('data-value'); }
    constructor(node) {
        node.innerHTML = formelHtml(node.getAttribute('data-value') || '');
        super(node);
    }
}
FormelBlot.blotName = 'formula';
FormelBlot.className = 'ql-formula';
FormelBlot.tagName = 'SPAN';
Quill.register(FormelBlot, true);

// Innholdet i et skrivefelt slik det lagres: formlene uten den ferdige tegningen.
function feltHtml(quill) {
    if (!quill.root.querySelector('.ql-formula')) return quill.root.innerHTML;
    const kopi = quill.root.cloneNode(true);
    kopi.querySelectorAll('.ql-formula').forEach(f => f.replaceChildren());
    return kopi.innerHTML;
}

// Tegner formlene i lagret innhold som skal vises i et ukeplankort.
function tegnFormler(html) {
    if (!html || !html.includes('ql-formula')) return html;
    const dok = new DOMParser().parseFromString(html, 'text/html');
    // html2canvas legger listemerket øverst på linja, ikke ved teksten, når en brøk gjør linja høy. Skriv det selv.
    dok.querySelectorAll('li').forEach(li => {
        if (!li.querySelector('.ql-formula')) return;
        const merke = dok.createElement('span');
        merke.className = 'li-merke';
        merke.textContent = li.parentElement.tagName === 'OL' ? `${[...li.parentElement.children].indexOf(li) + 1}.` : '•';
        li.classList.add('eget-merke');
        li.prepend(merke);
    });
    dok.querySelectorAll('.ql-formula').forEach(f => { f.innerHTML = formelHtml(f.getAttribute('data-value') || ''); });
    return dok.body.innerHTML;
}

const toolbarOptions = [['bold', 'italic', 'underline', 'strike'], [{ 'list': 'ordered' }, { 'list': 'bullet' }], [{ 'color': [] }, { 'background': [] }], ['link'], ['clean']];
// Dagsoverskriftene («Mandag:») er fete. Quill tar med seg formateringen til neste linje ved Enter, så teksten
// under ble også fet. Fjern fet skrift før Quills egen Enter-håndtering når markøren står rett bak et kolon.
const quillTastatur = {
    bindings: {
        dagoverskriftEnter: {
            key: 13,
            handler: function (range, context) {
                if (context.format.bold && /:\s*$/.test(context.prefix)) delete context.format.bold;
                return true;
            }
        },
        matematikk: { key: 'M', shortKey: true, handler: function () { apneFormel(this.quill); } }
    }
};
const quillOptions = { theme: 'snow', modules: { toolbar: toolbarOptions, keyboard: quillTastatur }, spellcheck: false };

// Eksempeladresse i lenkeboksen, og klikk på adressen i lenkeboksen åpner nettleseren (ikke appvinduet).
function klargjorLenkeEditor(quill) {
    const tooltip = quill.theme && quill.theme.tooltip;
    if (!tooltip) return;
    tooltip.textbox.setAttribute('data-link', t('https://eksempel.no'));
    // Quill gjør ingenting når lenkeknappen trykkes uten markert tekst – si fra i stedet.
    const toolbar = quill.getModule('toolbar');
    const standardHandler = toolbar.handlers.link;
    toolbar.addHandler('link', function (verdi) {
        const utvalg = quill.getSelection();
        if (verdi && (!utvalg || utvalg.length === 0)) return showToast(t('Marker teksten du vil gjøre om til lenke'));
        standardHandler.call(this, verdi);
        // Quill fyller boksen med den markerte teksten, som ser ut som at man skriver over den. Tøm den, men behold
        // «mailto:»-forslaget når den markerte teksten er en e-postadresse.
        if (verdi && !tooltip.textbox.value.startsWith('mailto:')) tooltip.textbox.value = '';
    });
    tooltip.root.querySelector('a.ql-preview')?.addEventListener('click', (e) => {
        const shell = window.__TAURI__ && window.__TAURI__.shell;
        if (!shell || !shell.open) return;
        e.preventDefault();
        shell.open(e.currentTarget.getAttribute('href')).catch(() => { });
    });
}

const quillAkt = new Quill('#editor-aktivitet', quillOptions);
const quillKrav = new Quill('#editor-krav', quillOptions);
klargjorLenkeEditor(quillAkt); klargjorLenkeEditor(quillKrav);
quillAkt.root.setAttribute('spellcheck', 'false'); quillKrav.root.setAttribute('spellcheck', 'false');

// Hvert felt har sin egen Quill-verktøylinje, så fet, farger og lister alltid viser riktig tilstand. Alle legges
// øverst i arket, og bare linja til feltet man skriver i, er synlig.
const VERKTOY_TITLER = {
    'ql-bold': 'Fet', 'ql-italic': 'Kursiv', 'ql-underline': 'Understreket', 'ql-strike': 'Gjennomstreket',
    'ql-link': 'Lenke (Ctrl+K)', 'ql-clean': 'Fjern formatering', 'ql-color': 'Tekstfarge', 'ql-background': 'Marker med farge'
};
function visVerktoylinje(quill) {
    document.querySelectorAll('#verktoy .ql-toolbar').forEach(t => t.classList.remove('vises'));
    quill.getModule('toolbar').container.classList.add('vises');
}
function flyttVerktoylinje(quill) {
    const linje = quill.getModule('toolbar').container;
    document.getElementById('verktoy').appendChild(linje);
    Object.entries(VERKTOY_TITLER).forEach(([klasse, tittel]) => linje.querySelectorAll('.' + klasse).forEach(k => { k.title = t(tittel); }));
    linje.querySelectorAll('.ql-list').forEach(k => { k.title = k.value === 'ordered' ? t('Nummerert liste') : t('Punktliste'); });
    quill.root.addEventListener('focus', () => visVerktoylinje(quill));
}

// Første ord er navnet som vises når man peker på ikonet. Resten er søkeord.
const IKONER = {
    'Skole': '📝 notat skrive oppgave|✏️ blyant skrive|🖊️ penn skrive|📚 bøker lese pensum|📖 bok lese|📓 skrivebok|📄 ark dokument|📋 utklippstavle liste|📎 binders vedlegg|📁 mappe|✂️ saks klippe|📏 linjal måle|📐 vinkel geometri matematikk|🧮 kuleramme regne matematikk|🎒 sekk skolesekk|🏫 skole|🎓 studenthatt eksamen|👩‍🏫 lærer undervisning|🗣️ snakke muntlig fremføring|👥 gruppe samarbeid|👤 person alene individuelt|🧠 hjerne tenke|🏠 hjem hjemme lekse|🚌 buss tur',
    'Fag': '➕ pluss matematikk|➖ minus matematikk|✖️ gange matematikk|➗ dele matematikk|📈 graf stige funksjon|📉 graf synke|📊 diagram statistikk|🧪 reagensrør kjemi naturfag|🔬 mikroskop biologi naturfag|⚗️ kolbe kjemi|🧬 dna biologi|⚛️ atom fysikk|🧲 magnet fysikk|⚡ lyn strøm energi|🔋 batteri strøm|🔭 teleskop astronomi|🌍 jordklode geografi samfunnsfag|🗺️ kart geografi|🏛️ tempel historie|⚖️ vekt lov rett samfunnsfag|🗳️ stemme valg demokrati|💰 penger økonomi|🎨 palett kunst|🎭 teater drama|🎵 note musikk|🎸 gitar musikk|🎹 piano musikk|🔨 hammer verktøy håndverk|🔧 skiftenøkkel verkstad|🧵 tråd sy|🍳 steke mat og helse|⛑️ hjelm førstehjelp|🌱 spire plante natur',
    'Digitalt': '💻 pc datamaskin|🖥️ skjerm|📱 mobil telefon|⌨️ tastatur|🖨️ skriver utskrift|📷 kamera bilde|🎥 film video|🎬 klapper film|🎧 hodetelefoner lytte|🎤 mikrofon lyd opptak|▶️ spill av video|🔗 lenke|📧 e-post|🌐 internett nett|🔍 søk finne|🤖 robot ki programmering|🎮 spill|💾 lagre',
    'Beskjeder': '✅ ferdig ok hake|☑️ avkrysset hake|❌ kryss feil nei|⚠️ varsel advarsel obs|❗ utropstegn viktig|❓ spørsmål|ℹ️ informasjon|💡 lyspære tips idé|📌 tegnestift husk|📍 sted kart|🚩 flagg frist|🔔 bjelle påminnelse|📣 ropert beskjed|💬 snakkeboble diskusjon|🔒 lås|🔑 nøkkel fasit|🎯 blink mål|🏁 målflagg ferdig|🚫 forbudt|🔁 gjenta repetisjon|➡️ pil høyre|⬅️ pil venstre|⬆️ pil opp levere|⬇️ pil ned laste ned|⭐ stjerne|🔴 rød sirkel|🟠 oransje sirkel|🟡 gul sirkel|🟢 grønn sirkel|🔵 blå sirkel|🟣 lilla sirkel|⚫ svart sirkel|⚪ hvit sirkel',
    'Tid og dager': '📅 kalender dato|🗓️ kalender uke|⏰ vekkerklokke tid frist|⏱️ stoppeklokke tid|⏳ timeglass tid|🕐 klokke time|☀️ sol sommer|⛅ sky sol vær|🌧️ regn vær|❄️ snø vinter|🍂 løv høst høstferie|🌷 tulipan vår|🐣 kylling påske|🎃 gresskar halloween|🎄 juletre jul|🎅 julenisse jul|🎁 gave|🕯️ lys advent|🎆 fyrverkeri nyttår|🎂 kake bursdag|🏖️ strand ferie|⛷️ ski vinterferie|🏕️ telt tur',
    'Ansikter og hender': '😊 smil glad|😃 glad|😄 ler|😂 lattertårer morsom|😉 blunk|😍 forelsket|😎 solbriller kul|🤔 tenker|🤓 nerd briller|😮 overrasket|😴 sover trøtt|😅 svette puh|😢 trist gråter|😬 anstrengt|🥳 fest|🤩 begeistret|👍 tommel opp bra|👎 tommel ned|👏 klapp applaus|🙌 jubel hender opp|👋 vinke hei|🙏 takk|💪 sterk muskel|🤝 håndtrykk samarbeid avtale|✋ hånd opp|👉 peke høyre|👀 øyne se',
    'Aktivitet og annet': '⚽ fotball gym|🏀 basketball gym|🏐 volleyball gym|🎾 tennis|🏓 bordtennis|🏃 løpe gym|🚶 gå tur|🚴 sykle|🏊 svømme|🧘 yoga ro|👟 joggesko gymtøy|🏆 pokal vinner|🥇 gullmedalje|🎉 konfetti feire|🎈 ballong|🔥 ild bra|🌟 glitrende stjerne|💯 hundre|❤️ hjerte rødt|💙 hjerte blått|💚 hjerte grønt|🌈 regnbue|🍎 eple|🍕 pizza|☕ kaffe pause|🥪 matpakke lunsj|🎲 terning sannsynlighet|♟️ sjakk|🧩 puslespill|🐶 hund|🐱 katt|🌳 tre natur|♻️ gjenvinning miljø'
};
// Én velger, som flyttes til verktøylinja den åpnes fra.
let ikonVelger = null, ikonQuill = null;

function byggIkonVelger() {
    ikonVelger = document.createElement('div');
    ikonVelger.className = 'emoji-popover';
    ikonVelger.innerHTML = `<input type="search" class="felt" placeholder="${t('Søk, f.eks. frist eller jul')}" aria-label="${t('Søk etter ikon')}" spellcheck="false" autocomplete="off"><div class="emoji-liste"></div>`;
    const liste = ikonVelger.querySelector('.emoji-liste');
    const sokefelt = ikonVelger.querySelector('input');
    const alle = Object.entries(IKONER).map(([navn, rad]) => {
        const oversatt = IKON_ORD[appSprak]?.[navn].split('|');
        return [t(navn), rad.split('|').map((i, nr) => {
            const mellom = i.indexOf(' ');
            const ord = oversatt?.[nr] || i.slice(mellom + 1);
            return { tegn: i.slice(0, mellom), ord: ord.replaceAll('_', ' '), navn: ord.split(' ')[0].replaceAll('_', ' ') };
        })];
    });
    const tegnListe = () => {
        const sok = sokefelt.value.trim().toLowerCase();
        const siste = (innstillinger['ikoner_sist'] || '').split(' ');
        const flate = alle.flatMap(([navn, ikoner]) => ikoner.map(i => ({ ...i, sok: `${i.ord} ${navn}`.toLowerCase() })));
        const grupper = sok ? [[t('Treff'), flate.filter(i => i.sok.includes(sok))]]
            : [[t('Sist brukt'), siste.map(tegn => flate.find(i => i.tegn === tegn)).filter(Boolean)], ...alle];
        liste.replaceChildren();
        grupper.filter(([, ikoner]) => ikoner.length).forEach(([navn, ikoner]) => {
            const tittel = document.createElement('div');
            tittel.className = 'emoji-cat-title';
            tittel.textContent = navn;
            const rute = document.createElement('div');
            rute.className = 'emoji-grid';
            ikoner.forEach(i => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'emoji-item';
                b.textContent = i.tegn;
                b.title = i.navn.charAt(0).toUpperCase() + i.navn.slice(1);
                b.setAttribute('aria-label', b.title);
                b.onclick = () => settInnIkon(i.tegn);
                rute.appendChild(b);
            });
            liste.append(tittel, rute);
        });
        if (!liste.firstChild) liste.innerHTML = `<p class="mut">${t('Ingen treff. Prøv et annet ord.')}</p>`;
        liste.scrollTop = 0;
    };
    sokefelt.addEventListener('input', tegnListe);
    ikonVelger.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); lukkIkonVelger(); ikonQuill.focus(); }
        if (e.key === 'Enter' && e.target === sokefelt) { e.preventDefault(); if (sokefelt.value.trim()) liste.querySelector('.emoji-item')?.click(); }
    });
    ikonVelger.apne = () => { sokefelt.value = ''; tegnListe(); sokefelt.focus(); };
}

function lukkIkonVelger() { ikonVelger?.remove(); }

function settInnIkon(tegn) {
    const { index, length } = ikonQuill.getSelection(true);
    if (length) ikonQuill.deleteText(index, length, 'user');
    ikonQuill.insertText(index, tegn + ' ', 'user');
    ikonQuill.setSelection(index + tegn.length + 1, 0, 'user');
    const siste = (innstillinger['ikoner_sist'] || '').split(' ').filter(t => t && t !== tegn);
    settInnstilling('ikoner_sist', [tegn, ...siste].slice(0, 16).join(' '));
    lukkIkonVelger();
}

function leggTilSettInnKnapper(quill) {
    const gruppe = document.createElement('span');
    gruppe.className = 'ql-formats';
    gruppe.style.position = 'relative';
    const knapp = (klasse, tittel, ikonNavn, onclick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = klasse;
        b.title = tittel;
        b.setAttribute('aria-label', tittel);
        b.innerHTML = ikon(ikonNavn);
        b.onclick = onclick;
        gruppe.appendChild(b);
    };
    knapp('ql-formel-btn', t('Matematikk (Ctrl+M)'), 'rot', () => apneFormel(quill));
    knapp('ql-emoji-btn', t('Sett inn ikon'), 'smile', () => {
        const apen = ikonVelger?.parentElement === gruppe;
        lukkIkonVelger();
        if (apen) return;
        if (!ikonVelger) byggIkonVelger();
        ikonQuill = quill;
        gruppe.appendChild(ikonVelger);
        ikonVelger.apne();
    });
    quill.getModule('toolbar').container.appendChild(gruppe);
    // Trykk på en formel i teksten for å endre den.
    quill.root.addEventListener('click', (e) => {
        const node = e.target.closest('.ql-formula');
        if (node) apneFormel(quill, Quill.find(node));
    });
}

document.addEventListener('click', (e) => {
    if (ikonVelger?.isConnected && !e.target.closest('.emoji-popover, .ql-emoji-btn')) lukkIkonVelger();
});

// Knappene i matematikkvinduet: [navn, slik knappen ser ut, det som settes inn]. «#0» er det markerte eller en tom
// rute, «#@» er tegnet foran markøren og «#?» er en tom rute.
const FORMEL_KNAPPER = {
    'Oppsett': [
        ['Brøk', '\\frac{a}{b}', '\\frac{#0}{#?}'], ['Opphøyd i andre', 'x^2', '#@^2'], ['Potens', 'x^n', '#@^{#?}'], ['Senket skrift', 'x_1', '#@_{#?}'],
        ['Kvadratrot', '\\sqrt{x}', '\\sqrt{#0}'], ['Rot med valgfritt tall', '\\sqrt[n]{x}', '\\sqrt[#?]{#0}'], ['Parentes', '(x)', '\\left(#0\\right)'],
        ['Absoluttverdi', '|x|', '\\left|#0\\right|'], ['Vektor', '\\vec{v}', '\\vec{#0}'], ['Vektor med to bokstaver', '\\overrightarrow{AB}', '\\overrightarrow{#0}'],
        ['Likningssett', '\\begin{cases}x\\\\y\\end{cases}', '\\begin{cases}#?\\\\#?\\end{cases}']
    ],
    'Tegn': [
        ['Gange', '\\cdot'], ['Dele', ':'], ['Pluss-minus', '\\pm'], ['Ikke lik', '\\ne'], ['Omtrent lik', '\\approx'], ['Mindre enn', '<'], ['Større enn', '>'],
        ['Mindre enn eller lik', '\\le'], ['Større enn eller lik', '\\ge'], ['Medfører', '\\Rightarrow'], ['Ekvivalent med', '\\Leftrightarrow'], ['Pil', '\\rightarrow'],
        ['Element i', '\\in'], ['Reelle tall', '\\mathbb{R}'], ['Uendelig', '\\infty'], ['Grader', '^\\circ', '#@^{\\circ}'], ['Prosent', '\\%'], ['Vinkel', '\\angle'],
        ['Parallell', '\\parallel'], ['Vinkelrett', '\\perp'], ['Pi', '\\pi'], ['Alfa', '\\alpha'], ['Beta', '\\beta'], ['Theta', '\\theta'], ['Delta', '\\Delta'], ['Lambda', '\\lambda']
    ],
    'Funksjoner': [
        ['Sinus', '\\sin'], ['Cosinus', '\\cos'], ['Tangens', '\\tan'], ['Logaritme', '\\lg'], ['Naturlig logaritme', '\\ln'],
        ['Grenseverdi', '\\lim', '\\lim_{#?\\to#?}'], ['Integral', '\\int', '\\int #0\\,\\mathrm{d}x'], ['Bestemt integral', '\\int_a^b', '\\int_{#?}^{#?}#0\\,\\mathrm{d}x'],
        ['Sum', '\\Sigma', '\\sum_{#?}^{#?}#0']
    ]
};
let formelFelt = null, formelMaal = null;

function formelFeil(tekst) { document.getElementById('formel-feil').textContent = tekst; }

// MathLive er stort og trengs bare her, så det lastes første gang vinduet åpnes.
async function klargjorFormelvindu() {
    if (formelFelt) return;
    if (!window.MathLive) await new Promise((ok, feil) => {
        const s = document.createElement('script');
        s.src = 'vendor/mathlive.min.js';
        s.onload = ok;
        s.onerror = () => feil(new Error('Fant ikke vendor/mathlive.min.js'));
        document.head.appendChild(s);
    });
    const { MathfieldElement } = window.MathLive;
    MathfieldElement.fontsDirectory = null;   // skriftene kommer fra katex.min.css
    MathfieldElement.soundsDirectory = null;
    MathfieldElement.decimalSeparator = ',';
    const felt = new MathfieldElement();
    felt.setAttribute('aria-label', t('Formel'));
    felt.mathVirtualKeyboardPolicy = 'manual';
    felt.popoverPolicy = 'off';
    felt.mathModeSpace = '\\:';
    document.getElementById('formel-felt').replaceChildren(felt);
    felt.menuItems = [];
    const latex = document.getElementById('formel-latex');
    felt.addEventListener('input', () => { latex.value = felt.value; formelFeil(''); });
    felt.addEventListener('keydown', (e) => {
        // I MathLives kommandomodus («\frac») fullfører Enter kommandoen, og Escape avbryter den.
        if (!['Enter', 'Escape'].includes(e.key) || felt.mode === 'latex') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') settInnFormel();
        else document.getElementById('formel').close();
    }, { capture: true });
    latex.addEventListener('input', () => { felt.setValue(latex.value, { silenceNotifications: true }); formelFeil(''); });

    const grupper = Object.entries(FORMEL_KNAPPER).map(([navn, rad]) => {
        const gruppe = document.createElement('div');
        gruppe.className = 'formel-gruppe';
        gruppe.setAttribute('role', 'group');
        gruppe.setAttribute('aria-label', t(navn));
        rad.forEach(([tittel, vis, settInn = vis]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn';
            b.title = t(tittel);
            b.setAttribute('aria-label', b.title);
            b.innerHTML = katex.renderToString(vis, { output: 'html' });
            b.onclick = () => { felt.insert(settInn, { focus: true, selectionMode: 'placeholder' }); latex.value = felt.value; formelFeil(''); };
            gruppe.appendChild(b);
        });
        return gruppe;
    });
    document.getElementById('formel-knapper').replaceChildren(...grupper);
    formelFelt = felt;
}

// blot: formelen som skal endres. Uten den settes en ny formel inn der markøren står.
async function apneFormel(quill, blot = null) {
    const utvalg = blot ? { index: quill.getIndex(blot), length: 1 } : quill.getSelection(true);
    try { await klargjorFormelvindu(); }
    catch (e) { console.error(e); return showToast(t('Kunne ikke åpne matematikkvinduet'), true); }
    const vindu = document.getElementById('formel');
    if (vindu.open) return;
    formelMaal = { quill, utvalg };
    const verdi = blot ? FormelBlot.value(blot.domNode) : '';
    document.getElementById('formel-tittel').textContent = blot ? t('Endre matematikk') : t('Sett inn matematikk');
    document.getElementById('formel-ok').textContent = blot ? t('Lagre endringen') : t('Sett inn');
    document.getElementById('formel-latex').value = verdi;
    formelFeil('');
    vindu.showModal();
    formelFelt.setValue(verdi, { silenceNotifications: true });
    formelFelt.focus();
    formelFelt.executeCommand('moveToMathfieldEnd');
}

function settInnFormel() {
    // «3,5» er et desimaltall. Uten klammer setter LaTeX mellomrom etter kommaet.
    const latex = document.getElementById('formel-latex').value.trim().replace(/(\d),(?=\d)/g, '$1{,}');
    if (!latex) return formelFeil(t('Skriv inn en formel først.'));
    if (latex.includes('\\placeholder')) return formelFeil(t('Fyll ut de tomme rutene først.'));
    try { formelHtml(latex, true); }
    catch (e) { return formelFeil(t('Formelen kan ikke vises. Sjekk det som står i LaTeX-feltet.')); }
    const { quill, utvalg } = formelMaal;
    document.getElementById('formel').close();
    if (utvalg.length) quill.deleteText(utvalg.index, utvalg.length, 'user');
    quill.insertEmbed(utvalg.index, 'formula', latex, 'user');
    quill.setSelection(utvalg.index + 1, 0, 'user');
}
document.getElementById('formel-ok').addEventListener('click', settInnFormel);
document.getElementById('formel-latex').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); settInnFormel(); } });
document.getElementById('formel-avbryt').addEventListener('click', () => document.getElementById('formel').close());
// Escape skal bare lukke matematikkvinduet, ikke noe under det.
document.getElementById('formel').addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
document.getElementById('formel').addEventListener('close', () => formelMaal?.quill.focus());

leggTilSettInnKnapper(quillAkt); leggTilSettInnKnapper(quillKrav);
flyttVerktoylinje(quillAkt); flyttVerktoylinje(quillKrav); visVerktoylinje(quillAkt);

// UTF-8 trygge base64-hjelpefunksjoner for delingskoder
function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function base64ToUtf8(str) {
    const binary = atob(str);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
}

let currentFagData = [];
const undervisningsDagerListe = ["Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag"];
const lekseDagerListe = ["Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag", "Mandag (neste uke)"];

// Ord og dager i selve ukeplanen, på språket til faget.
const SPRAK_CONFIG = {
    "Bokmål": {
        days: {
            "Mandag": "Mandag",
            "Tirsdag": "Tirsdag",
            "Onsdag": "Onsdag",
            "Torsdag": "Torsdag",
            "Fredag": "Fredag",
            "Mandag (neste uke)": "Mandag (neste uke)"
        },
        homeworkLabels: {
            "Mandag": "Til mandag:",
            "Tirsdag": "Til tirsdag:",
            "Onsdag": "Til onsdag:",
            "Torsdag": "Til torsdag:",
            "Fredag": "Til fredag:",
            "Mandag (neste uke)": (nextWk) => `Til mandag (uke ${nextWk}):`
        },
        editorHeaders: {
            week: "Uke",
            topic: "Tema",
            activities: "Aktivitet",
            homework: "Arbeidskrav",
            thisWeek: "Denne uken",
            nextWeek: "Neste uke"
        },
        previewHeaders: {
            weekPrefix: "UKE",
            links: "LENKER"
        }
    },
    "Nynorsk": {
        days: {
            "Mandag": "Måndag",
            "Tirsdag": "Tysdag",
            "Onsdag": "Onsdag",
            "Torsdag": "Torsdag",
            "Fredag": "Fredag",
            "Mandag (neste uke)": "Måndag (neste veke)"
        },
        homeworkLabels: {
            "Mandag": "Til måndag:",
            "Tirsdag": "Til tysdag:",
            "Onsdag": "Til onsdag:",
            "Torsdag": "Til torsdag:",
            "Fredag": "Til fredag:",
            "Mandag (neste uke)": (nextWk) => `Til måndag (veke ${nextWk}):`
        },
        editorHeaders: {
            week: "Veke",
            topic: "Tema",
            activities: "Aktivitetar",
            homework: "Arbeidskrav",
            thisWeek: "Denne veka",
            nextWeek: "Neste veke"
        },
        previewHeaders: {
            weekPrefix: "VEKE",
            links: "LENKJER"
        }
    },
    "Engelsk": {
        days: {
            "Mandag": "Monday",
            "Tirsdag": "Tuesday",
            "Onsdag": "Wednesday",
            "Torsdag": "Thursday",
            "Fredag": "Friday",
            "Mandag (neste uke)": "Monday (next week)"
        },
        homeworkLabels: {
            "Mandag": "For Monday:",
            "Tirsdag": "For Tuesday:",
            "Onsdag": "For Wednesday:",
            "Torsdag": "For Thursday:",
            "Fredag": "For Friday:",
            "Mandag (neste uke)": (nextWk) => `For Monday (week ${nextWk}):`
        },
        editorHeaders: {
            week: "Week",
            topic: "Topic",
            activities: "Activities",
            homework: "Homework",
            thisWeek: "This week",
            nextWeek: "Next week"
        },
        previewHeaders: {
            weekPrefix: "WEEK",
            links: "LINKS"
        }
    },
    "Spansk": {
        days: {
            "Mandag": "Lunes",
            "Tirsdag": "Martes",
            "Onsdag": "Miércoles",
            "Torsdag": "Jueves",
            "Fredag": "Viernes",
            "Mandag (neste uke)": "Lunes (próxima semana)"
        },
        homeworkLabels: {
            "Mandag": "Para el lunes:",
            "Tirsdag": "Para el martes:",
            "Onsdag": "Para el miércoles:",
            "Torsdag": "Para el jueves:",
            "Fredag": "Para el viernes:",
            "Mandag (neste uke)": (nextWk) => `Para el lunes (semana ${nextWk}):`
        },
        editorHeaders: {
            week: "Semana",
            topic: "Tema",
            activities: "Actividades",
            homework: "Tareas",
            thisWeek: "Esta semana",
            nextWeek: "Próxima semana"
        },
        previewHeaders: {
            weekPrefix: "SEMANA",
            links: "ENLACES"
        }
    },
    "Tysk": {
        days: {
            "Mandag": "Montag",
            "Tirsdag": "Dienstag",
            "Onsdag": "Mittwoch",
            "Torsdag": "Donnerstag",
            "Fredag": "Freitag",
            "Mandag (neste uke)": "Montag (nächste Woche)"
        },
        homeworkLabels: {
            "Mandag": "Bis Montag:",
            "Tirsdag": "Bis Dienstag:",
            "Onsdag": "Bis Mittwoch:",
            "Torsdag": "Bis Donnerstag:",
            "Fredag": "Bis Freitag:",
            "Mandag (neste uke)": (nextWk) => `Bis Montag (Woche ${nextWk}):`
        },
        editorHeaders: {
            week: "Woche",
            topic: "Thema",
            activities: "Aktivitäten",
            homework: "Hausaufgaben",
            thisWeek: "Diese Woche",
            nextWeek: "Nächste Woche"
        },
        previewHeaders: {
            weekPrefix: "WOCHE",
            links: "LINKS"
        }
    },
    "Fransk": {
        kolon: "\u00a0:",
        days: {
            "Mandag": "Lundi",
            "Tirsdag": "Mardi",
            "Onsdag": "Mercredi",
            "Torsdag": "Jeudi",
            "Fredag": "Vendredi",
            "Mandag (neste uke)": "Lundi (semaine prochaine)"
        },
        homeworkLabels: {
            "Mandag": "Pour lundi\u00a0:",
            "Tirsdag": "Pour mardi\u00a0:",
            "Onsdag": "Pour mercredi\u00a0:",
            "Torsdag": "Pour jeudi\u00a0:",
            "Fredag": "Pour vendredi\u00a0:",
            "Mandag (neste uke)": (nextWk) => `Pour lundi (semaine ${nextWk})\u00a0:`
        },
        editorHeaders: {
            week: "Semaine",
            topic: "Thème",
            activities: "Activités",
            homework: "Devoirs",
            thisWeek: "Cette semaine",
            nextWeek: "Semaine prochaine"
        },
        previewHeaders: {
            weekPrefix: "SEMAINE",
            links: "LIENS"
        }
    }
};

// Et fag som ikke har fått et eget språk, følger programmet.
const FOLG_PROGRAMMET = 'auto';
function ekteSprak(sprak) { return SPRAK_CONFIG[sprak] ? sprak : appSprak; }
function sprakForFag(fagnavn) { return ekteSprak(currentFagData.find(f => f.navn === fagnavn)?.sprak); }
function sprakConfigForFag(fagnavn) { return SPRAK_CONFIG[sprakForFag(fagnavn)]; }

// Språket til en PDF: fagenes eget når alle har det samme, ellers språket i programmet.
function fellesSprak(fagnavn) {
    const alle = new Set(fagnavn.map(sprakForFag));
    return alle.size === 1 ? [...alle][0] : appSprak;
}

function fyllFagvalg(select, fagliste, medSkoleaar = false) {
    select.replaceChildren(...fagliste.map(f => new Option(medSkoleaar ? `${f.navn} (${f.skoleaar})` : f.navn, f.navn)));
}

// Om lista til en <select> står åpen. Eldre WebView2 kjenner ikke :open, men håndterer Escape selv.
function valglisteApen() {
    return CSS.supports('selector(:open)') && !!document.querySelector('select:open');
}

// Nedtrekk: knapper med data-fall åpner .fall i samme .dd. Bare ett er åpent om gangen.
function lukkNedtrekk(unntatt = null) {
    document.querySelectorAll('.dd.apen').forEach(d => { if (d !== unntatt) d.classList.remove('apen'); });
}
document.addEventListener('click', (e) => {
    const knapp = e.target.closest('[data-fall]');
    const dd = knapp && knapp.closest('.dd');
    lukkNedtrekk(dd || (e.target.closest('.uke-fall') ? e.target.closest('.dd') : null));
    if (!dd) return;
    dd.classList.toggle('apen');
    if (dd.classList.contains('apen')) dd.dispatchEvent(new CustomEvent('apnet'));
});
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const apen = document.querySelector('.dd.apen');
    if (apen) { lukkNedtrekk(); apen.querySelector('[data-fall]').focus(); return; }
    if (valglisteApen()) return;   // Escape lukker bare lista, ikke dialogen den står i
    document.querySelectorAll('.modal').forEach(m => { m.style.display = 'none'; });
});

const MENYVALG = {
    'editor': ['menu-editor'], 'preview': ['menu-preview'], 'fag': ['menu-fag'],
    'search': ['menu-search', 'menu-archive-toggle'], 'timeline': ['menu-timeline', 'menu-archive-toggle'],
    'export': ['menu-export', 'menu-settings'],
    'settings-utseende': ['menu-settings-utseende', 'menu-settings'],
    'settings-sprak': ['menu-settings-sprak', 'menu-settings'],
    'settings-skriving': ['menu-settings-skriving', 'menu-settings'],
    'settings-skoleaar': ['menu-settings-skoleaar', 'menu-settings'],
    'settings-db': ['menu-settings-db', 'menu-settings'],
    'about': ['menu-about', 'menu-settings'], 'changelog': ['menu-changelog', 'menu-settings']
};

// Fanen som åpnes når man trykker på «Innstillinger» i menyen: den man sist var på.
let sisteInnstilling = 'settings-utseende';

window.switchView = async function (viewName) {
    const gjelder = nyKjoring('visning');
    if (MENYVALG[viewName].includes('menu-settings')) sisteInnstilling = viewName;
    document.querySelectorAll('.menu-item, .submenu-item').forEach(el => el.classList.remove('active'));
    MENYVALG[viewName].forEach(id => document.getElementById(id).classList.add('active'));

    await lagreUtestaende();
    if (!gjelder()) return;

    if (viewName === 'editor' && currentFagData.length > 0) await loadPlan();
    if (viewName === 'preview') await loadPreviewDropdown();
    if (!gjelder()) return;
    if (viewName === 'fag') loadSettings();
    if (viewName === 'search') apneSok();
    if (viewName === 'timeline') apneTidslinje();
    if (viewName === 'export') {
        loadExportDropdown();
        document.getElementById('export-status').textContent = "";
        document.getElementById('import-status').textContent = "";
    }
    if (viewName === 'changelog') renderChangelog();

    document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active'));
    document.getElementById(`view-${viewName}`).classList.add('active');
    document.getElementById('main-content').scrollTop = 0;
};
document.querySelector('.menu-item').classList.add('active');

document.querySelectorAll('.close-modal').forEach(btn => btn.onclick = () => { btn.closest('.modal').style.display = 'none'; });
// mousedown, ikke click: ellers lukkes dialogen når man markerer tekst og slipper musa utenfor.
window.addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal') && !valglisteApen()) e.target.style.display = "none"; });

function harInnhold(p) {
    return !!p && !!((p.tema || '').trim() || tekstUtenMal(p.aktivitet) || tekstUtenMal(p.arbeidskrav));
}

// Teksten i et felt uten de fete dagsoverskriftene, som kommer fra malen.
function tekstUtenMal(html) {
    if (!html) return '';
    const dok = new DOMParser().parseFromString(html, 'text/html');
    if (dok.querySelector('img, .ql-formula')) return 'bilde';
    dok.querySelectorAll('strong').forEach(e => e.remove());
    return dok.body.textContent.replace(/\u00a0/g, ' ').trim();
}

let planIModal = null;
function visModalMedPlan(data) {
    const container = document.getElementById('prev-week-content');
    const brukBtn = document.getElementById('bruk-plan-btn');
    planIModal = harInnhold(data) ? data : null;
    document.getElementById('prev-week-num').textContent = data ? data.uke : '–';
    container.innerHTML = planIModal ? buildCardHtml(data) : `<p class="info-tekst">${t('Fant ingen tidligere plan i dette faget.')}</p>`;
    brukBtn.style.display = planIModal ? '' : 'none';
    brukBtn.lastElementChild.textContent = t('Kopier inn i uke {uke}', { uke: document.getElementById('uke-input').value });
    document.getElementById("modal-sist-uke").style.display = 'grid';
}

// Kopierer en gammel plan inn i uka som er valgt i Planlegger. Spør først hvis uka har innhold.
async function brukPlan(plan) {
    if (!await lagreUtestaende()) return;
    const select = document.getElementById('fag-select');
    const fag = [...select.options].some(o => o.value === plan.fag) ? plan.fag : select.value;
    if (!fag) return showToast(t('Legg til et fag først'), true);
    const uke = Number(document.getElementById('uke-input').value), ar = Number(document.getElementById('aar-input').value);
    try {
        const finnes = await invokeCommand('hent_plan', { uke, ar, fag });
        if (harInnhold(finnes) && !await spor({ tittel: t('Erstatte planen i uke {uke}?', { uke }), tekst: t('{fag} har allerede en plan denne uken.', { fag }), ok: t('Erstatt'), farlig: true })) return;
        const ny = { uke, ar, fag, tema: plan.tema || '', aktivitet: plan.aktivitet || '', arbeidskrav: plan.arbeidskrav || '' };
        await lagreUke(ny);
    } catch (e) {
        console.error(e);
        return showToast(t('Kunne ikke kopiere planen'), true);
    }
    document.getElementById('modal-sist-uke').style.display = 'none';
    select.value = fag;
    settInnstilling('sist_fag', fag);
    await switchView('editor');
    showToast(t('Planen er kopiert til uke {uke}', { uke }));
}
document.getElementById('bruk-plan-btn').addEventListener('click', () => { if (planIModal) brukPlan(planIModal); });

document.getElementById('sist-uke-btn').addEventListener('click', async () => {
    try {
        const uke = document.getElementById('uke-input').value; const aar = document.getElementById('aar-input').value; const fag = document.getElementById('fag-select').value;
        const data = await invokeCommand('hent_forrige_plan', { uke: Number(uke), ar: Number(aar), fag: fag });
        visModalMedPlan(data);
    } catch (e) { showToast(t('Kunne ikke hente forrige plan'), true); }
});

function updateEditorLanguageUI(sprak) {
    const cfg = SPRAK_CONFIG[sprak];
    document.getElementById('header-col-uke').textContent = cfg.editorHeaders.week;
    document.getElementById('header-col-tema').textContent = cfg.editorHeaders.topic;
    document.getElementById('header-col-akt').textContent = cfg.editorHeaders.activities;
    document.getElementById('header-col-krav').textContent = cfg.editorHeaders.homework;
    visUkestatus('editor', sprak);
}

// Linja under ukenummeret: «Denne uken» eller «Neste uke», datoene, og lenken tilbake når man er lenger unna.
function visUkestatus(hvor, sprak) {
    const { thisWeek, nextWeek } = SPRAK_CONFIG[sprak].editorHeaders;
    const v = UKEVELGERE[hvor];
    const { uke, aar } = v.hent();
    const naa = isoUke(), neste = flyttUke(naa.uke, naa.aar, 1);
    const erNaa = uke === naa.uke && aar === naa.aar, erNeste = uke === neste.uke && aar === neste.aar;
    const merke = v.rot.querySelector('.uke-merke');
    merke.textContent = erNaa ? thisWeek : erNeste ? nextWeek : '';
    merke.classList.toggle('neste', erNeste);
    v.rot.querySelector('.uke-dato').textContent = ukeDatoer(uke, aar, uke, sprak);
    v.rot.querySelector('.uke-naa').style.display = erNaa || erNeste ? 'none' : '';
}

async function settUke(uke, aar) {
    document.getElementById('aar-input').value = aar;
    document.getElementById('uke-input').value = uke;
    document.getElementById('uke-display').textContent = uke;
    await loadPlan();
}

function lesUke(prefiks) {
    const naa = isoUke();
    return {
        uke: parseInt(document.getElementById(prefiks + 'uke-input').value) || naa.uke,
        aar: parseInt(document.getElementById(prefiks + 'aar-input').value) || naa.aar
    };
}

// Ukevelgeren er den samme i Planlegger og Visning.
const UKEVELGERE = {
    editor: { rot: document.getElementById('editor-uke'), hent: () => lesUke(''), sett: settUke, fag: () => [document.getElementById('fag-select').value] },
    preview: { rot: document.getElementById('preview-uke'), hent: () => lesUke('preview-'), sett: settVisningUke, fag: () => fagIVisning() }
};

function klargjorUkevelger(v) {
    const { rot } = v;
    const liste = rot.querySelector('.uke-liste'), felt = rot.querySelector('.uke-tall'), feil = rot.querySelector('.uke-feil');
    const bla = delta => { const n = v.hent(), m = flyttUke(n.uke, n.aar, delta); v.sett(m.uke, m.aar); };
    const [forrige, neste] = rot.querySelectorAll(':scope > .btn-ikon');
    forrige.addEventListener('click', () => bla(-1));
    neste.addEventListener('click', () => bla(1));
    rot.querySelector('.uke-naa').addEventListener('click', () => { const n = isoUke(); v.sett(n.uke, n.aar); });

    const velg = (uke, aar) => { lukkNedtrekk(); v.sett(uke, aar); rot.querySelector('.ukeknapp').focus(); };
    const rullTil = knapp => { liste.scrollTop = knapp.offsetTop - liste.clientHeight / 2 + knapp.offsetHeight / 2; };
    const finn = uke => liste.querySelector(`[data-uke="${uke}"]`);

    rot.querySelector('.ukev').addEventListener('apnet', async () => {
        const valgt = v.hent(), naa = isoUke(), nesteUke = flyttUke(naa.uke, naa.aar, 1);
        const uker = ukerISkoleaar(skoleaarForUke(valgt.uke, valgt.aar));
        liste.innerHTML = '';
        uker.forEach(([uke, aar]) => {
            const er = x => x.uke === uke && x.aar === aar;
            const b = document.createElement('button');
            b.type = 'button';
            b.dataset.uke = uke;
            b.dataset.aar = aar;
            if (er(valgt)) { b.className = 'valgt'; b.setAttribute('aria-current', 'true'); }
            b.innerHTML = `<b>${t('Uke {uke}', { uke })}</b><span>${ukeDatoer(uke, aar)}</span><small class="${er(naa) || er(nesteUke) ? 'neste' : ''}">${er(naa) ? t('Denne uken') : er(nesteUke) ? t('Neste uke') : ''}</small>`;
            b.onclick = () => velg(uke, aar);
            liste.appendChild(b);
        });
        felt.value = '';
        felt.placeholder = valgt.uke;
        feil.textContent = '';
        rullTil(finn(valgt.uke));
        felt.focus({ preventScroll: true });
        // Merk ukene som har innhold. Kommer etterpå, så lista åpner med en gang.
        try {
            const planer = (await Promise.all(v.fag().filter(Boolean).map(f => invokeCommand('hent_planer_for_fag', { fag: f })))).flat();
            planer.forEach(p => {
                if (!harInnhold(p)) return;
                const b = liste.querySelector(`[data-uke="${p.uke}"][data-aar="${p.år}"] small`);
                if (b && !b.textContent) b.textContent = t('Har plan');
            });
        } catch (e) { /* merkene er ikke kritiske */ }
    });
    felt.addEventListener('input', () => {
        feil.textContent = '';
        liste.querySelector('.treff')?.classList.remove('treff');
        const b = finn(parseInt(felt.value));
        if (b) { b.classList.add('treff'); rullTil(b); }
    });
    rot.querySelector('.uke-form').addEventListener('submit', (e) => {
        e.preventDefault();
        if (!felt.value.trim()) return lukkNedtrekk();
        const b = finn(parseInt(felt.value));
        if (b) return velg(Number(b.dataset.uke), Number(b.dataset.aar));
        feil.textContent = t('Uke {uke} finnes ikke i dette skoleåret.', { uke: felt.value.trim() });
        felt.select();
    });
}
Object.values(UKEVELGERE).forEach(klargjorUkevelger);

// Fanene tegnes fra den skjulte <select>-en, som fortsatt er fasit for valgt fag.
function tegnFaner(id, select, valgt, velg, foerst = []) {
    const rot = document.getElementById(id);
    rot.innerHTML = '';
    [...foerst, ...[...select.options].map(o => [o.value, o.textContent])].forEach(([verdi, tekst]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'fane' + (verdi === valgt ? ' valgt' : '');
        b.setAttribute('aria-pressed', verdi === valgt);
        b.textContent = b.title = tekst;
        b.onclick = () => velg(verdi);
        rot.appendChild(b);
    });
}

function tegnEditorFaner() {
    const select = document.getElementById('fag-select');
    tegnFaner('editor-faner', select, select.value, navn => {
        if (navn === select.value) return;
        select.value = navn;
        select.dispatchEvent(new Event('change'));
    });
    const tom = select.options.length === 0;
    const ny = document.getElementById('ny-fag-fane');
    ny.innerHTML = ikon('plus') + (tom ? t('Legg til ditt første fag') : '');
    ny.className = tom ? 'btn btn-primary' : 'btn btn-ikon';
}

async function loadSubjects() {
    currentFagData = await invokeCommand('hent_fag');
    const filteredFag = currentFagData.filter(f => f.skoleaar === currentSchoolYear);

    // Ved oppstart er lista tom: start på faget som sist var i bruk.
    const select = document.getElementById('fag-select');
    const currentSelection = select.value || innstillinger['sist_fag'] || '';
    fyllFagvalg(select, filteredFag);

    if (filteredFag.some(f => f.navn === currentSelection)) select.value = currentSelection;
    else select.value = filteredFag.length > 0 ? filteredFag[0].navn : '';

    loadPlan();
    loadExportDropdown();
}

// Leser endringene Quill ennå ikke har meldt fra om, så innhold som lastes inn ikke regnes som skriving.
function ferdigLastet(...quiller) {
    quiller.forEach(q => q.update('silent'));
    isLoadingData = false;
    isEditorDirty = false;
}

// Uten et fag og en uke å lagre til skal man ikke kunne skrive: teksten ville blitt borte.
function sperrFelter(sperret) { document.getElementById('editor-grid-enkel').inert = sperret; }

// En ukeplan er fullført når det står noe i både tema og aktivitet. Arbeidskrav er ofte tomt med vilje.
function erFullfort(p) { return !!p && !!(p.tema || '').trim() && !!tekstUtenMal(p.aktivitet); }

// Under arket: hvor mange av fagene som har en fullført plan i uka som er valgt.
async function oppdaterFerdigstatus() {
    const gjelder = nyKjoring('ferdigstatus');
    const el = document.getElementById('ferdig-status'), { uke, aar } = lesUke('');
    const fag = currentFagData.filter(f => f.skoleaar === currentSchoolYear).map(f => f.navn);
    let planer = [];
    try {
        planer = await Promise.all(fag.map(f => invokeCommand('hent_plan', { uke, ar: aar, fag: f })));
    } catch (e) { fag.length = 0; /* skjules, statusen er ikke kritisk */ }
    if (!gjelder()) return;
    el.hidden = fag.length === 0;
    if (el.hidden) return;
    const mangler = fag.filter((f, i) => !erFullfort(planer[i])), antall = fag.length - mangler.length;
    document.getElementById('ferdig-tekst').textContent = t('Uke {uke}: {antall} av {alle} fullført', { uke, antall, alle: fag.length });
    el.querySelector('.ferdig-strek > span').style.width = `${antall / fag.length * 100}%`;
    delete el.dataset.tips;
    el.title = mangler.length ? t('Mangler tema eller aktivitet: {fag}', { fag: mangler.join(', ') }) : t('Alle fagene har tema og aktivitet');
}

// Viser planen for valgt fag og uke. Lagrer først det som står i feltene fra før.
async function loadPlan() {
    const gjelder = nyKjoring('plan');
    if (!await lagreUtestaende()) {
        // Teksten er ikke lagret og må ikke skrives over: gå tilbake til faget og uka den hører til.
        if (!gjelder()) return;
        document.getElementById('fag-select').value = activeEditorFag;
        document.getElementById('uke-input').value = activeEditorUke;
        document.getElementById('aar-input').value = activeEditorAar;
        document.getElementById('uke-display').textContent = stabelState ? `${stabelState.fra}–${stabelState.til}` : activeEditorUke;
        tegnEditorFaner();
        return;
    }
    if (!gjelder()) return;
    isLoadingData = true;
    tegnEditorFaner();
    oppdaterFerdigstatus();
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    const fagNavn = document.getElementById('fag-select').value;

    const fag = currentFagData.find(f => f.navn === fagNavn);
    const cfg = sprakConfigForFag(fagNavn);

    updateEditorLanguageUI(sprakForFag(fagNavn));
    sperrFelter(!fagNavn);

    if (!fagNavn) {
        document.getElementById('tema-input').value = "";
        quillAkt.setContents([]);
        quillKrav.setContents([]);
        activeEditorFag = null;
        activeEditorUke = null;
        activeEditorAar = null;
        isEditorDirty = false;
        isLoadingData = false;
        skjulStabelEditor();
        oppdaterPeriodeBanner(null);
        return;
    }

    activeEditorFag = fagNavn;
    activeEditorUke = uke;
    activeEditorAar = aar;
    isEditorDirty = false;

    // Har faget en aktiv periodeplan med egne bokser per uke, vises den i stedet for enkeltuka.
    const lagretStabel = hentLagretStabel(fagNavn, aar);
    if (lagretStabel) {
        oppdaterPeriodeBanner(null);
        await visStabelEditor(fagNavn, Number(aar), lagretStabel.fra, lagretStabel.til);
        return;
    }
    skjulStabelEditor();

    try {
        const data = await invokeCommand('hent_plan', { uke: Number(uke), ar: Number(aar), fag: fagNavn });
        if (!gjelder()) return;
        document.getElementById('tema-input').value = data ? data.tema : '';

        if (data && data.aktivitet) quillAkt.root.innerHTML = data.aktivitet;
        else {
            quillAkt.setContents([]);
            stabelMalAktivitet(quillAkt, fag, cfg);
        }

        if (data && data.arbeidskrav) quillKrav.root.innerHTML = data.arbeidskrav;
        else {
            quillKrav.setContents([]);
            stabelMalKrav(quillKrav, fag, cfg, Number(uke), Number(aar));
        }
        ferdigLastet(quillAkt, quillKrav);
        oppdaterPeriodeBanner(null);
        try {
            const periode = await invokeCommand('hent_periode_for_uke', { fag: fagNavn, ar: Number(aar), uke: Number(uke) });
            if (gjelder()) oppdaterPeriodeBanner(periode);
        } catch (e) { /* banner er ikke kritisk */ }
    } catch (e) {
        if (!gjelder()) return;
        // Tøm feltene, og ikke la dem lagres: ellers havner forrige ukes tekst på denne uka.
        console.error(e);
        document.getElementById('tema-input').value = '';
        quillAkt.setContents([]);
        quillKrav.setContents([]);
        ferdigLastet(quillAkt, quillKrav);
        activeEditorFag = null;
        sperrFelter(true);
        settLagretStatus('feil');
        showToast(t('Kunne ikke hente ukeplanen'), true);
    }
}

// Lagringene går én om gangen, i den rekkefølgen de kom. Svarer true når planen er lagret.
let lagringIGang = Promise.resolve(true);
function utførLagring(erAutolagring = false) {
    lagringIGang = lagringIGang.then(() => lagreEditor(erAutolagring));
    return lagringIGang;
}

async function lagreEditor(erAutolagring) {
    if (!activeEditorFag) return true;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    // Nullstilles før kallet, så det som skrives mens lagringen pågår også blir lagret.
    isEditorDirty = false;
    try {
        if (stabelState) await lagreStabelRader();
        else await lagreUke({
            uke: Number(activeEditorUke),
            ar: Number(activeEditorAar),
            fag: activeEditorFag,
            tema: document.getElementById('tema-input').value,
            aktivitet: feltHtml(quillAkt),
            arbeidskrav: feltHtml(quillKrav)
        });
        lagringFeilet = false;
        if (!isEditorDirty) settLagretStatus('ok');
        oppdaterFerdigstatus();
        if (!erAutolagring) showToast(stabelState ? t('Periodeplan lagret') : t('Ukeplan lagret'));
        return true;
    } catch (e) {
        console.error(e);
        isEditorDirty = true;
        settLagretStatus('feil');
        if (!erAutolagring || !lagringFeilet) showToast(t('Fikk ikke lagret. Prøver igjen om litt.'), true);
        lagringFeilet = true;
        clearTimeout(autoSaveTimer);
        autoSaveTimer = setTimeout(() => utførLagring(true), 5000);
        return false;
    }
}

// Er uka del av en periodeplan med felles boks, får de andre ukene samme innhold.
async function lagreUke(plan) {
    await invokeCommand('lagre_plan', plan);
    try {
        await invokeCommand('propager_til_periode', plan);
    } catch (e) { console.error('Kunne ikke oppdatere de andre ukene i periodeplanen:', e); }
}
document.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() !== 's' || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (activeEditorFag) utførLagring(false);
});

function openNullstillModal() {
    const fagNavn = document.getElementById('fag-select').value;
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    if (!fagNavn) return;

    const undertittel = document.getElementById('nullstill-modal-undertittel');
    undertittel.textContent = t('Dette vil fjerne alt innhold du har skrevet for «{fag}» i uke {uke} ({aar}) og tilbakestille til standard mal.', { fag: fagNavn, uke, aar });
    const modal = document.getElementById('modal-nullstill');
    modal.style.display = 'grid';
}

async function bekreftNullstillUke() {
    const modal = document.getElementById('modal-nullstill');
    modal.style.display = 'none';

    const fagNavn = document.getElementById('fag-select').value;
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    if (!fagNavn) return;

    await lagringIGang;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    isLoadingData = true;

    const fag = currentFagData.find(f => f.navn === fagNavn);
    const cfg = sprakConfigForFag(fagNavn);

    document.getElementById('tema-input').value = "";
    quillAkt.setContents([]);
    stabelMalAktivitet(quillAkt, fag, cfg);

    quillKrav.setContents([]);
    stabelMalKrav(quillKrav, fag, cfg, Number(uke), Number(aar));

    ferdigLastet(quillAkt, quillKrav);
    // Gjelder bare denne uka, også når den er del av en periodeplan. Derfor ikke lagreUke().
    try {
        await invokeCommand('lagre_plan', {
            uke: Number(uke), ar: Number(aar), fag: fagNavn, tema: '',
            aktivitet: feltHtml(quillAkt), arbeidskrav: feltHtml(quillKrav)
        });
        settLagretStatus('ok');
        oppdaterFerdigstatus();
    } catch (e) {
        console.error('Feil ved nullstilling:', e);
        showToast(t('Kunne ikke nullstille uken'), true);
    }
}

document.getElementById('nullstill-uke-btn').addEventListener('click', openNullstillModal);
document.getElementById('nullstill-avbryt-btn').addEventListener('click', () => {
    const modal = document.getElementById('modal-nullstill');
    modal.style.display = 'none';
});
document.getElementById('nullstill-bekreft-btn').addEventListener('click', bekreftNullstillUke);

function triggerAutoSave() {
    if (isLoadingData) return;
    isEditorDirty = true;
    settLagretStatus('venter');
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
        utførLagring(true);
    }, 1500);
}
document.getElementById('tema-input').addEventListener('input', triggerAutoSave);
quillAkt.on('text-change', (delta, oldDelta, source) => { if (source === 'user') triggerAutoSave(); });
quillKrav.on('text-change', (delta, oldDelta, source) => { if (source === 'user') triggerAutoSave(); });

document.getElementById('fag-select').addEventListener('change', () => {
    settInnstilling('sist_fag', document.getElementById('fag-select').value);
    loadPlan();
});

document.getElementById('share-btn').addEventListener('click', async () => {
    const plan = { tema: document.getElementById('tema-input').value, aktivitet: feltHtml(quillAkt), arbeidskrav: feltHtml(quillKrav) };
    try {
        await navigator.clipboard.writeText('UPLAN::' + utf8ToBase64(JSON.stringify(plan)));
        showToast(t('Delingskode kopiert'));
    } catch (e) {
        console.error(e);
        showToast(t('Kunne ikke kopiere'), true);
    }
});
document.getElementById('import-modal-btn').addEventListener('click', () => {
    document.getElementById('import-textarea').value = '';
    document.getElementById('import-error-msg').textContent = '';
    document.getElementById('modal-import').style.display = 'grid';
});
document.getElementById('confirm-import-btn').addEventListener('click', () => {
    let data;
    try {
        data = JSON.parse(base64ToUtf8(document.getElementById('import-textarea').value.trim().replace('UPLAN::', '')));
    } catch (e) {
        document.getElementById('import-error-msg').textContent = t('Ugyldig kode.');
        return;
    }
    isLoadingData = true;
    document.getElementById('tema-input').value = data.tema || '';
    quillAkt.root.innerHTML = data.aktivitet || '';
    quillKrav.root.innerHTML = data.arbeidskrav || '';
    ferdigLastet(quillAkt, quillKrav);
    utførLagring(true);
    document.getElementById('modal-import').style.display = 'none';
    showToast(t('Ukeplan importert'));
});

function loadExportDropdown() {
    const select = document.getElementById('export-fag-select');
    fyllFagvalg(select, currentFagData, true);
    const aktivtFag = document.getElementById('fag-select').value;
    if (aktivtFag) select.value = aktivtFag;
}
document.getElementById('do-export-fag-btn').addEventListener('click', async () => {
    const fag = document.getElementById('export-fag-select').value; const status = document.getElementById('export-status'); if (!fag) return;
    try { const data = await invokeCommand('eksporter_fag', { navn: fag, sprak: sprakForFag(fag) }); status.textContent = t('Lagret: {sti}', { sti: data.filename }); status.className = 'status status-ok'; } catch (e) { status.textContent = t('Eksport feilet: {feil}', { feil: t(String(e)) }); status.className = 'status status-feil'; }
});
document.getElementById('open-export-folder-btn').addEventListener('click', async () => { await invokeCommand('open_export_folder'); });
document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files[0]; const status = document.getElementById('import-status'); if (!file) return;
    status.textContent = t('Leser fil...'); status.className = 'status';
    const reader = new FileReader();
    reader.onload = async (evt) => {
        try {
            const jsonData = JSON.parse(evt.target.result);
            if (!jsonData.meta.skoleaar) jsonData.meta.skoleaar = currentSchoolYear;
            status.textContent = t('Importerer...'); const result = await invokeCommand('importer_fag', { meta: jsonData.meta, planer: jsonData.planer }); status.textContent = t('Suksess! Fag: {fag} ({antall} planer)', { fag: result.nyttNavn, antall: result.antallPlaner }); status.className = 'status status-ok'; await loadSubjects();
        } catch (err) { status.textContent = t('Feil: {feil}', { feil: t(String(err.message || err)) }); status.className = 'status status-feil'; }
        e.target.value = '';
    };
    reader.readAsText(file);
});

function createDaySelector(c, s, k, isHomework, currentSprak) {
    const el = document.getElementById(c);
    el.innerHTML = '';
    const cfg = SPRAK_CONFIG[ekteSprak(currentSprak)];
    const days = isHomework ? lekseDagerListe : undervisningsDagerListe;
    days.forEach(d => {
        const x = document.createElement('button');
        x.type = 'button';
        x.className = `day-toggle ${s.includes(d) ? k : ''}`;
        x.dataset.canonical = d;
        x.textContent = cfg.days[d] || d;
        x.setAttribute('aria-pressed', s.includes(d));
        x.onclick = () => x.setAttribute('aria-pressed', x.classList.toggle(k));
        el.appendChild(x);
    });
}
function getSelectedDays(c, k) {
    const el = document.getElementById(c);
    const s = [];
    el.querySelectorAll(`.${k}`).forEach(x => s.push(x.dataset.canonical || x.textContent));
    return s;
}

document.getElementById('setting-fag-sprak').addEventListener('change', (e) => {
    const sprak = e.target.value;
    const selectedUndervisning = getSelectedDays('undervisning-selector', 'selected');
    const selectedHomework = getSelectedDays('lekse-selector', 'selected-homework');
    createDaySelector('undervisning-selector', selectedUndervisning, 'selected', false, sprak);
    createDaySelector('lekse-selector', selectedHomework, 'selected-homework', true, sprak);
});

// Språkene faget kan ha. Øverst: samme språk som programmet.
function fyllFagsprak(valgt) {
    const select = document.getElementById('setting-fag-sprak');
    select.replaceChildren(
        new Option(t('Følg programmet ({sprak})', { sprak: t(appSprak) }), FOLG_PROGRAMMET),
        ...Object.keys(SPRAK).map(s => new Option(t(s), s)));
    select.value = SPRAK[valgt] ? valgt : FOLG_PROGRAMMET;
}

// Navnet på faget som endres i dialogen, eller null når et nytt fag legges til.
let fagSomEndres = null;

window.openAddFagModal = function () {
    fagSomEndres = null;
    document.getElementById('modal-fag-title').textContent = t('Legg til fag');
    document.getElementById('setting-fag-navn').value = '';
    fyllFagsprak(FOLG_PROGRAMMET);
    createDaySelector('undervisning-selector', [], 'selected', false, FOLG_PROGRAMMET);
    createDaySelector('lekse-selector', [], 'selected-homework', true, FOLG_PROGRAMMET);
    document.getElementById('save-subject-btn').textContent = t('Lagre fag');
    document.getElementById('slett-fag-btn').style.display = 'none';
    document.getElementById('settings-status').textContent = '';
    document.getElementById('modal-fag').style.display = 'grid';
    document.getElementById('setting-fag-navn').focus();
};

// Ukedagene på faste plasser, med de valgte uthevet, så fagene kan sammenlignes nedover i «Mine fag».
// Et trykk på en dag slår den av eller på og lagrer med en gang. `felt` er dager eller leksedager.
function dagRute(navn, fag, felt, liste) {
    const navnPa = SPRAK_CONFIG[appSprak].days;
    const rute = document.createElement('div');
    rute.className = 'dagrute';
    rute.setAttribute('role', 'group');
    rute.setAttribute('aria-label', `${navn}: ${fag.navn}`);
    liste.forEach(d => {
        const b = document.createElement('button');
        b.type = 'button';
        const nesteUke = d === 'Mandag (neste uke)';   // pilen hopper over helga
        b.innerHTML = (nesteUke ? ikon('hopp') : '') + navnPa[nesteUke ? 'Mandag' : d].slice(0, 2);
        b.title = navnPa[d] || d;
        b.setAttribute('aria-label', b.title);
        const vis = () => b.setAttribute('aria-pressed', (fag[felt] || []).includes(d));
        const bytt = () => {
            const valgte = fag[felt] || [];
            fag[felt] = liste.filter(x => (x === d) !== valgte.includes(x));
            vis();
        };
        b.onclick = async () => {
            bytt();
            try {
                await invokeCommand('lagre_nytt_fag', { navn: fag.navn, dager: fag.dager || [], leksedager: fag.leksedager || [], skoleaar: fag.skoleaar, sprak: fag.sprak });
            } catch (e) {
                console.error(e);
                bytt();
                showToast(t('Kunne ikke lagre faget'), true);
            }
        };
        vis();
        rute.appendChild(b);
    });
    return rute;
}

async function loadSettings() {
    await loadSubjects();
    const container = document.getElementById('fag-cards-container');
    container.innerHTML = '';
    document.getElementById('fag-skoleaar').textContent = currentSchoolYear;
    const filtered = currentFagData.filter(f => f.skoleaar === currentSchoolYear);

    if (filtered.length === 0) {
        container.innerHTML = `<div class="tomt"><h3>${t('Ingen fag ennå')}</h3><p class="mut">${t('Legg til faget og klassen du underviser i, så kan du skrive den første ukeplanen.')}</p></div>`;
        return;
    }

    container.innerHTML = `<div class="fag-rad fag-hode" aria-hidden="true"><span>${t('Fag')}</span><span>${t('Undervisningsdager')}</span><span>${t('Arbeidskrav til')}</span><span>${t('Språk')}</span></div>`;
    filtered.forEach(f => {
        const rad = document.createElement('div');
        rad.className = 'fag-rad';
        rad.innerHTML = `<h3>${escHtml(f.navn)}</h3><span class="mut">${t(ekteSprak(f.sprak))}</span>
            <button type="button" class="btn">${ikon('pen')}${t('Endre')}</button>`;
        rad.firstElementChild.after(
            dagRute(t('Undervisning'), f, 'dager', undervisningsDagerListe),
            dagRute(t('Arbeidskrav til'), f, 'leksedager', lekseDagerListe));
        rad.querySelector('.btn').onclick = () => editSubject(f.navn);
        container.appendChild(rad);
    });
}

function editSubject(n) {
    const f = currentFagData.find(x => x.navn === n);
    if (!f) return;
    fagSomEndres = n;
    const sprak = f.sprak;
    document.getElementById('modal-fag-title').textContent = t('Endre {fag}', { fag: f.navn });
    document.getElementById('setting-fag-navn').value = f.navn;
    fyllFagsprak(sprak);
    createDaySelector('undervisning-selector', f.dager || [], 'selected', false, sprak);
    createDaySelector('lekse-selector', f.leksedager || [], 'selected-homework', true, sprak);
    document.getElementById('slett-fag-btn').style.display = '';
    document.getElementById('slett-fag-btn').onclick = () => deleteSubject(n);
    document.getElementById('save-subject-btn').textContent = t('Lagre endringer');
    document.getElementById('settings-status').textContent = '';
    document.getElementById('modal-fag').style.display = 'grid';
}

document.getElementById('cancel-edit-btn').addEventListener('click', () => {
    document.getElementById('modal-fag').style.display = 'none';
});

document.getElementById('save-subject-btn').addEventListener('click', async () => {
    const n = document.getElementById('setting-fag-navn').value.trim();
    if (!n) return showToast(t('Skriv inn navnet på faget'), true);
    const sprak = document.getElementById('setting-fag-sprak').value;
    const d = getSelectedDays('undervisning-selector', 'selected');
    const l = getSelectedDays('lekse-selector', 'selected-homework');
    try {
        if (fagSomEndres && fagSomEndres !== n) await renameSubject(fagSomEndres, n);
    } catch (e) {
        return showToast(t(String(e || 'Kunne ikke endre navnet')), true);
    }
    try {
        await invokeCommand('lagre_nytt_fag', { navn: n, dager: d, leksedager: l, skoleaar: currentSchoolYear, sprak: sprak });
        await loadSettings();
        document.getElementById('modal-fag').style.display = 'none';
    } catch (e) {
        showToast(t('Kunne ikke lagre faget'), true);
    }
});

async function deleteSubject(n) {
    if (await spor({ tittel: t('Slette {fag}?', { fag: n }), tekst: t('Faget fjernes fra listen. Ukeplanene du har skrevet, beholdes i databasen.'), ok: t('Slett fag'), farlig: true })) {
        try {
            await invokeCommand('slett_fag', { navn: n });
            await loadSettings();
            document.getElementById('modal-fag').style.display = 'none';
        } catch (e) { showToast(t('Kunne ikke slette faget'), true); }
    }
}

// Gir faget og ukeplanene nytt navn. Er faget åpent i Planlegger, blir det stående valgt.
async function renameSubject(gammelt, nytt) {
    if (!await lagreUtestaende()) throw t('Kunne ikke endre navnet');
    await invokeCommand('endre_navn_fag', { gammeltNavn: gammelt, nyttNavn: nytt });
    fagSomEndres = nytt;
    if (activeEditorFag === gammelt) activeEditorFag = nytt;
    document.querySelectorAll('#fag-select option').forEach(o => { if (o.value === gammelt) o.value = nytt; });
    if (innstillinger['sist_fag'] === gammelt) settInnstilling('sist_fag', nytt);
}

// Setter Visning til samme fag og uke som Planlegger.
function synkVisning() {
    const s = document.getElementById('preview-fag-select');
    const filtered = currentFagData.filter(f => f.skoleaar === currentSchoolYear);
    fyllFagvalg(s, filtered);

    const activeFag = document.getElementById('fag-select').value;
    if (activeFag && filtered.some(f => f.navn === activeFag)) {
        s.value = activeFag;
    } else if (filtered.length > 0) {
        s.value = filtered[0].navn;
    }

    // Uka følger Planlegger.
    const { uke, aar } = lesUke('');
    document.getElementById('preview-uke-input').value = uke;
    document.getElementById('preview-aar-input').value = aar;
    lastVisningsvalg();
}

function lastVisningsvalg() {
    document.getElementById('toggle-all-fag').checked = localStorage.getItem('ukeplan_previewVisAlleFag') === 'true';
    document.getElementById('toggle-hide-header').checked = localStorage.getItem('ukeplan_previewSkjulHeader') === 'true';
    // På som standard: bare en eksplisitt «false» skrur av.
    document.getElementById('toggle-hele-perioden').checked = localStorage.getItem('ukeplan_previewHelePerioden') !== 'false';
}

async function loadPreviewDropdown() {
    synkVisning();
    await renderPreview();
}

document.getElementById('toggle-hele-perioden').addEventListener('change', (e) => {
    localStorage.setItem('ukeplan_previewHelePerioden', e.target.checked);
    renderPreview();
});

document.getElementById('toggle-hide-header').addEventListener('change', (e) => {
    localStorage.setItem('ukeplan_previewSkjulHeader', e.target.checked);
    renderPreview();
});

function settVisningUke(uke, aar) {
    document.getElementById('preview-uke-input').value = uke;
    document.getElementById('preview-aar-input').value = aar;
    renderPreview();
}

const ALLE_FAG = '\u0000alle';
function velgVisningFag(navn) {
    const alle = navn === ALLE_FAG;
    document.getElementById('toggle-all-fag').checked = alle;
    localStorage.setItem('ukeplan_previewVisAlleFag', alle);
    if (!alle) document.getElementById('preview-fag-select').value = navn;
    renderPreview();
}

function fagIVisning() {
    const s = document.getElementById('preview-fag-select');
    return document.getElementById('toggle-all-fag').checked ? [...s.options].map(o => o.value) : [s.value];
}

function tegnVisningHode() {
    const s = document.getElementById('preview-fag-select');
    const alle = document.getElementById('toggle-all-fag').checked;
    tegnFaner('preview-faner', s, alle ? ALLE_FAG : s.value, velgVisningFag, [[ALLE_FAG, t('Alle fag')]]);
    document.getElementById('preview-uke-display').textContent = lesUke('preview-').uke;
    visUkestatus('preview', appSprak);
}

// Tom uke i Visning: si fra, med snarvei til Planlegger på samme fag og uke.
function visTomVisning(el, tekst) {
    el.innerHTML = `<div class="tomt"><h3></h3><button type="button" class="btn btn-primary">${ikon('pen')}${t('Skriv planen')}</button></div>`;
    el.querySelector('h3').textContent = tekst;
    el.querySelector('.btn').onclick = async () => {
        const { uke, aar } = lesUke('preview-');
        const fag = document.getElementById('preview-fag-select').value;
        document.getElementById('uke-input').value = uke;
        document.getElementById('aar-input').value = aar;
        document.getElementById('uke-display').textContent = uke;
        if (fag) document.getElementById('fag-select').value = fag;
        await switchView('editor');
    };
}

/* ---------- Lenker i planer ----------
   Lenker ligger som <a href> i Quill-feltene (aktivitet og arbeidskrav). Et bilde kan ikke klikkes, så på kortet
   blir lenketeksten understreket med [n] bak. «Kopier bilde» legger samtidig en klikkbar lenkeliste på
   utklippstavlen, og PDF-eksporten legger klikkbare områder over lenketeksten. */
const LENKE_PROTOKOLLER = ['http:', 'https:', 'mailto:', 'tel:'];

function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// «khanacademy.org» → «https://khanacademy.org», «navn@skole.no» → «mailto:navn@skole.no».
function normaliserLenkeUrl(url) {
    const u = String(url || '').trim();
    if (!u || /^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(u)) return 'mailto:' + u;
    return 'https://' + u.replace(/^\/\//, '');
}

// Ett register per bilde: samme adresse får samme nummer, og nummereringen går på tvers av ukene i en stabel.
function opprettLenkeRegister() { return { liste: [], nrPerUrl: new Map() }; }

// Bytter <a> i et Quill-felt med understreket tekst (+ [n] når visNr) og registrerer lenken. Teksten beholder
// adresse og nummer som data-attributter, så kopiering og PDF-eksport kan finne dem igjen i DOM-en.
// Felt uten lenker returneres uendret.
function merkLenker(html, reg, visNr = true) {
    if (!html || !/<a[\s>]/i.test(html)) return html;
    const dok = new DOMParser().parseFromString(html, 'text/html');
    dok.querySelectorAll('a').forEach(a => {
        const url = (a.getAttribute('href') || '').trim();
        let gyldig = false;
        try { gyldig = LENKE_PROTOKOLLER.includes(new URL(url).protocol); } catch (e) { /* relativ eller ugyldig adresse */ }
        const tekst = dok.createElement('span');
        tekst.className = 'preview-lenke';
        while (a.firstChild) tekst.appendChild(a.firstChild);
        if (!gyldig) { a.replaceWith(tekst); return; }
        let nr = reg.nrPerUrl.get(url);
        if (!nr) { nr = reg.liste.length + 1; reg.nrPerUrl.set(url, nr); reg.liste.push({ nr, url }); }
        tekst.dataset.url = url;
        tekst.dataset.nr = nr;
        if (!visNr) { a.replaceWith(tekst); return; }
        const nrEl = dok.createElement('sup');
        nrEl.className = 'preview-lenke-nr';
        nrEl.textContent = `[${nr}]`;
        a.replaceWith(tekst, nrEl);
    });
    return dok.body.innerHTML;
}

// Lenkene som står i kortet/stabelen, sortert etter nummer: [{ nr, url, tittel }].
function lenkerFraKort(el) {
    const funnet = new Map();
    el.querySelectorAll('.preview-lenke[data-url]').forEach(s => {
        const nr = Number(s.dataset.nr);
        if (!funnet.has(nr)) funnet.set(nr, { nr, url: s.dataset.url, tittel: s.textContent.replace(/\s+/g, ' ').trim() || s.dataset.url });
    });
    return Array.from(funnet.values()).sort((a, b) => a.nr - b.nr);
}

// Ukenummeret til kortet/stabelen («40», eller «41–44» for en stabel eller periode), fra data-uke på kortene.
function ukeTekstFraKort(el) {
    const kort = el.matches('.preview-card') ? [el] : Array.from(el.querySelectorAll('.preview-card'));
    const uker = kort.flatMap(k => (k.dataset.uke || '').match(/\d+/g) || []).map(Number);
    if (uker.length === 0) return '';
    const fra = Math.min(...uker), til = Math.max(...uker);
    return fra === til ? `${fra}` : `${fra}–${til}`;
}

// Lenkene som tekst til utklippstavlen: klikkbar liste (html) og ren tekst som reserve. Bildet tas med i html-en,
// for mottakere som velger html-formatet framfor bildeformatet.
function lenkeUtklipp(lenker, el, fagnavn, bildeDataUrl) {
    const store = ord => `${ord.charAt(0)}${ord.slice(1).toLowerCase()}`;
    const cfg = sprakConfigForFag(fagnavn);
    const overskrift = `${store(cfg.previewHeaders.links)} – ${store(cfg.previewHeaders.weekPrefix)} ${ukeTekstFraKort(el)}`;
    const liste = lenker.map(l => `<li><a href="${escHtml(l.url)}">${escHtml(l.tittel)}</a></li>`).join('');
    const html = `<p><img src="${bildeDataUrl}"></p><p><strong>${escHtml(overskrift)}</strong></p><ol>${liste}</ol>`;
    const tekst = `${overskrift}\n${lenker.map(l => `${l.nr}. ${l.tittel} – ${l.url}`).join('\n')}`;
    return { html, tekst };
}

function blobTilDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const leser = new FileReader();
        leser.onload = () => resolve(leser.result);
        leser.onerror = () => reject(leser.error);
        leser.readAsDataURL(blob);
    });
}

// opts.visFag = false utelater fagnavnet i headeren (uke-teksten beholdes). Brukes i stabler
// med flere uker, der faget bare trenger å stå på første kort.
// opts.lenkeReg: felles lenkenummerering for en stabel. opts.lenkeNr = false skjuler [n] (PDF og utskrift).
function buildCardHtml(d, hideHeader = false, opts = {}) {
    const cfg = sprakConfigForFag(d.fag);
    const lenkeReg = opts.lenkeReg || opprettLenkeRegister();
    const visLenkeNr = opts.lenkeNr !== false;
    const aktivitetHtml = tegnFormler(merkLenker(d.aktivitet, lenkeReg, visLenkeNr));
    const arbeidskravHtml = tegnFormler(merkLenker(d.arbeidskrav, lenkeReg, visLenkeNr));

    const ukeTekst = (d._periode && d._periode.startUke !== d._periode.sluttUke)
        ? `${d._periode.startUke}–${d._periode.sluttUke}`
        : `${d.uke}`;
    const fagTekst = opts.visFag === false ? '' : d.fag;
    const headerHtml = hideHeader ? '' : `<div class="preview-header"><span>${escHtml(fagTekst)}</span><span>${cfg.previewHeaders.weekPrefix} ${ukeTekst}</span></div>`;
    const kolonne = (nr, tittel, innhold) => `<div class="preview-section s${nr}"><span class="preview-h">${tittel}</span><div class="preview-tekst">${innhold || '–'}</div></div>`;
    return `<div class="preview-card" data-uke="${ukeTekst}">${headerHtml}<div class="preview-grid">${kolonne(1, cfg.editorHeaders.topic, escHtml(d.tema || ''))}${kolonne(2, cfg.editorHeaders.activities, aktivitetHtml)}${kolonne(3, cfg.editorHeaders.homework, arbeidskravHtml)}</div></div>`;
}

// «Hele perioden»-bryteren i Visning (på som standard).
function visHelePerioden() {
    return document.getElementById('toggle-hele-perioden').checked;
}

// Periodens intervall for faget når uka ligger i en periodeplan med egne bokser, ellers null.
function hentPeriodeIntervall(fag, aar, uke) {
    if (!visHelePerioden()) return null;
    const lagret = hentLagretStabel(fag, aar);
    return lagret && uke >= lagret.fra && uke <= lagret.til ? lagret : null;
}

// Periodeinfo (felles boks) til kort-headeren, «Uke 41–44». Tom når «Hele perioden» er av.
async function hentPeriodeForVisning(fag, aar, uke) {
    if (!visHelePerioden()) return null;
    try {
        return await invokeCommand('hent_periode_for_uke', { fag, ar: aar, uke });
    } catch (e) { return null; /* intervall i header er ikke kritisk */ }
}

// Ukebokser for et intervall i stigende rekkefølge (uker uten innhold hoppes over).
// Uker med delt innhold (samme periode) slås sammen til én boks som viser hele periodens
// intervall. Brukes av visning, PDF og utskrift.
async function hentStabelBokser(fag, aar, fra, til) {
    const planer = await invokeCommand('hent_planer_stabel', { fag, aar, start: fra, slutt: til });
    return slaSammenPerioder(planer.filter(p => p.tema || p.aktivitet || p.arbeidskrav));
}

// Uker med delt innhold (samme periode) blir én boks.
function slaSammenPerioder(planer) {
    const sett = new Set();
    const bokser = [];
    for (const p of planer) {
        if (p.periodeId != null) {
            if (sett.has(p.periodeId)) continue;
            sett.add(p.periodeId);
            p._periode = { startUke: p.periodeStart, sluttUke: p.periodeSlutt };
        }
        bokser.push(p);
    }
    return bokser;
}

// Boksene som skal vises for ett fag i en gitt uke: hele perioden under hverandre når faget har
// en periodeplan med egne bokser (`_stabel`), ellers den ene uka (med intervall om den er en felles boks).
async function hentVisningsBokser(fag, aar, uke) {
    const intervall = hentPeriodeIntervall(fag, aar, uke);
    if (intervall) {
        const bokser = await hentStabelBokser(fag, aar, intervall.fra, intervall.til).catch(() => []);
        bokser.forEach((b, i) => { b._stabel = true; b._forste = i === 0; });
        return bokser;
    }
    const plan = await invokeCommand('hent_plan', { uke, ar: aar, fag }).catch(() => null);
    if (!plan || !(plan.tema || plan.aktivitet || plan.arbeidskrav)) return [];
    const pi = await hentPeriodeForVisning(fag, aar, uke);
    if (pi) plan._periode = pi;
    return [plan];
}

// Kortene i en stabel: uke-header på hvert kort, men fagnavnet bare på første. «Skjul header»
// fjerner fagnavnet helt (uke-headerne beholdes, ellers ser man ikke hvilken uke et kort gjelder).
function stabelKortHtml(bokser, hideHeader) {
    // Lenkene nummereres gjennom hele stabelen, så tallene passer til lenkelista som kopieres sammen med bildet.
    const lenkeReg = opprettLenkeRegister();
    return bokser.map((b, i) => buildCardHtml(b, false, { visFag: i === 0 && !hideHeader, lenkeReg })).join('');
}

// Flere uker under hverandre i én beholder, slik at «Kopier bilde» gir ett samlet bilde.
async function renderPreviewStabel(el, fag, intervall, gjelder) {
    const { aar } = lesUke('preview-');
    let bokser = [];
    try {
        bokser = await hentStabelBokser(fag, aar, intervall.fra, intervall.til);
    } catch (e) {
        if (gjelder()) el.innerHTML = `<p class="info-tekst">${t('Feil ved henting av ukeplaner.')}</p>`;
        return;
    }

    if (!gjelder()) return;
    if (bokser.length === 0) {
        visTomVisning(el, t('Ingen ukeplaner i uke {uke}', { uke: `${intervall.fra}–${intervall.til}` }));
        return;
    }

    const hideHeader = document.getElementById('toggle-hide-header').checked;
    el.innerHTML = `<div class="preview-stabel">${stabelKortHtml(bokser, hideHeader)}</div>`;
}

async function renderPreview() {
    const gjelder = nyKjoring('forhandsvisning');
    const el = document.getElementById('preview-container');
    const hideHeader = document.getElementById('toggle-hide-header').checked;
    const showAll = document.getElementById('toggle-all-fag').checked;
    const { uke, aar } = lesUke('preview-');
    tegnVisningHode();
    document.getElementById('kopier-bilde-btn').style.display = showAll ? 'none' : '';

    if (showAll) {
        const subjects = currentFagData.filter(f => f.skoleaar === currentSchoolYear);
        if (subjects.length === 0) {
            el.innerHTML = `<p class="info-tekst">${t('Ingen fag registrert for dette skoleåret.')}</p>`;
            return;
        }

        try {
            // Fag med periodeplan (egne bokser) får hele perioden under hverandre, de andre bare uka.
            const boksSett = await Promise.all(subjects.map(f => hentVisningsBokser(f.navn, aar, uke)));
            if (!gjelder()) return;

            el.innerHTML = '';
            let count = 0;
            boksSett.forEach((bokser, idx) => {
                if (bokser.length === 0) return;
                const fagnavn = subjects[idx].navn;
                const wrapper = document.createElement('div');
                wrapper.className = 'fag-card-block';

                const innhold = bokser[0]._stabel
                    ? `<div class="preview-stabel">${stabelKortHtml(bokser, hideHeader)}</div>`
                    : buildCardHtml(bokser[0], hideHeader);

                wrapper.innerHTML = `<div class="row"><h3>${escHtml(fagnavn)}</h3><span class="sp"></span><button type="button" class="btn btn-primary">${ikon('copy')}${t('Kopier bilde')}</button></div>${innhold}`;
                wrapper.querySelector('.btn').onclick = () => kopierKortBilde(wrapper.lastElementChild, fagnavn);
                el.appendChild(wrapper);
                count++;
            });

            if (count === 0) {
                visTomVisning(el, t('Ingen ukeplaner i uke {uke}', { uke }));
            }
        } catch (e) {
            if (gjelder()) el.innerHTML = `<p class="info-tekst">${t('Feil ved henting av ukeplaner.')}</p>`;
        }
        return;
    }

    const fag = document.getElementById('preview-fag-select').value;
    // Fag med periodeplan (egne bokser) i valgt uke: hele perioden under hverandre.
    const intervall = fag ? hentPeriodeIntervall(fag, aar, uke) : null;
    if (intervall) return renderPreviewStabel(el, fag, intervall, gjelder);

    let plan = null;
    try {
        if (fag) plan = await invokeCommand('hent_plan', { uke, ar: aar, fag });
        if (plan) plan._periode = await hentPeriodeForVisning(fag, aar, uke);
    } catch (e) {
        if (gjelder()) el.innerHTML = `<p class="info-tekst">${t('Feil ved henting av ukeplanen.')}</p>`;
        return;
    }
    if (!gjelder()) return;
    if (harInnhold(plan)) el.innerHTML = buildCardHtml(plan, hideHeader);
    else visTomVisning(el, fag ? t('Ingen plan for {fag} i uke {uke}', { fag, uke }) : t('Ingen plan i uke {uke}', { uke }));
}

const KOPIBILDE_SKALA = 1.5;                // ~1700 px bredde for et kort, godt nok til utskrift i A4-bredde
const KOPIBILDE_MAKS_PIKSLER = 3_000_000;   // tak på bildets størrelse i piksler (før skalering)

// Tom beholder i fast bredde utenfor skjermen, til det som skal bli bilde. Tegnes kortet slik det står i vinduet,
// blir bildet bredt og strukket når programmet er maksimert, og høyt og smalt i et lite vindu.
function utenforSkjermen(bredde) {
    const el = document.createElement('div');
    el.style.cssText = `position:fixed; left:-99999px; top:0; width:${bredde}px;`;
    document.body.appendChild(el);
    return el;
}

async function kopierKortBilde(kilde, fagnavn) {
    const kort = kilde.cloneNode(true);
    const beholder = utenforSkjermen(UKEPLAN_KORTBREDDE);
    beholder.appendChild(kort);
    try {
        // Bildet skal være skarpt nok til Word/Teams uten å bli gigantisk (treg koding og stor utklippstavle
        // på trege PC-er). Skalaen begrenses av samlet pikselflate og av canvas-grensen (~16000 px høyde).
        const bredde = Math.max(1, kort.offsetWidth), hoyde = Math.max(1, kort.offsetHeight);
        const scale = Math.max(1, Math.min(KOPIBILDE_SKALA, Math.sqrt(KOPIBILDE_MAKS_PIKSLER / (bredde * hoyde)), 15000 / hoyde));
        const canvas = await html2canvas(kort, { scale, backgroundColor: '#ffffff', logging: false, useCORS: true });
        const bilde = await new Promise(ferdig => canvas.toBlob(ferdig));

        // Har planen lenker, følger de med som tekst (klikkbar liste) i samme utklipp som bildet.
        const typer = { 'image/png': bilde };
        const lenker = lenkerFraKort(kort);
        if (lenker.length > 0) {
            const { html, tekst } = lenkeUtklipp(lenker, kort, fagnavn, await blobTilDataUrl(bilde));
            typer['text/html'] = new Blob([html], { type: 'text/html' });
            typer['text/plain'] = new Blob([tekst], { type: 'text/plain' });
        }
        await navigator.clipboard.write([new ClipboardItem(typer)]);
        showToast(lenker.length > 0 ? t('Bilde og lenker for {fag} kopiert', { fag: fagnavn }) : t('Bilde for {fag} kopiert', { fag: fagnavn }));
    } catch (e) {
        console.error(e);
        showToast(t('Kunne ikke kopiere bildet'), true);
    } finally {
        beholder.remove();
    }
}

// «Kopier bilde» i Planlegger: samme kort som i Visning, uten å måtte bytte dit.
document.getElementById('editor-kopier-btn').addEventListener('click', async () => {
    const fag = activeEditorFag;
    if (!fag) return showToast(t('Legg til et fag først'), true);
    await lagreUtestaende();
    lastVisningsvalg();
    const { uke, aar } = lesUke('');
    const skjulHeader = document.getElementById('toggle-hide-header').checked;
    try {
        const bokser = await hentVisningsBokser(fag, aar, uke);
        if (!bokser.some(harInnhold)) return showToast(t('Skriv noe i planen først'), true);
        const holder = document.createElement('div');
        holder.innerHTML = bokser[0]._stabel ? `<div class="preview-stabel">${stabelKortHtml(bokser, skjulHeader)}</div>` : buildCardHtml(bokser[0], skjulHeader);
        kopierKortBilde(holder.firstElementChild, fag);
    } catch (e) {
        console.error(e);
        showToast(t('Feil ved bildegenerering'), true);
    }
});
document.getElementById('editor-pdf-btn').addEventListener('click', async () => {
    if (!activeEditorFag) return showToast(t('Legg til et fag først'), true);
    await lagreUtestaende();
    synkVisning();
    openPdfExportModal(true);
});

let pdfExportLastPath = null;

function openPdfExportModal(bareValgtFag = false) {
    const modal = document.getElementById('modal-pdf-export');
    const list = document.getElementById('pdf-export-fag-list');
    const showAll = !bareValgtFag && document.getElementById('toggle-all-fag').checked;
    const singleFag = document.getElementById('preview-fag-select').value;
    const subjects = currentFagData.filter(f => f.skoleaar === currentSchoolYear);
    const { uke, aar } = lesUke('preview-');

    const stabel = showAll || !singleFag ? null : hentPeriodeIntervall(singleFag, aar, uke);
    document.getElementById('pdf-export-tekst').textContent = t('Velg fagene som skal være med for uke {uke}.', { uke: stabel ? `${stabel.fra}–${stabel.til}` : uke });

    list.innerHTML = '';
    if (subjects.length === 0) {
        list.innerHTML = `<p class="mut">${t('Ingen fag registrert for dette skoleåret.')}</p>`;
    } else {
        subjects.forEach(f => {
            const checked = showAll || f.navn === singleFag;
            const row = document.createElement('label');
            row.className = 'switch-label';
            row.innerHTML = `<span>${escHtml(f.navn)}</span><span class="switch"><input type="checkbox" class="pdf-export-fag-checkbox" data-fag="${escHtml(f.navn)}" ${checked ? 'checked' : ''}><span class="slider"></span></span>`;
            list.appendChild(row);
        });
    }

    document.getElementById('pdf-export-view-select').style.display = '';
    document.getElementById('pdf-export-view-status').style.display = 'none';
    modal.style.display = 'grid';
}

function closePdfExportModal() {
    document.getElementById('modal-pdf-export').style.display = 'none';
}

function showPdfExportStatus({ icon, farge, text, actions }) {
    document.getElementById('pdf-export-view-select').style.display = 'none';
    document.getElementById('pdf-export-view-status').style.display = '';
    const ikonEl = document.getElementById('pdf-export-status-icon');
    ikonEl.innerHTML = ikon(icon, icon === 'spin' ? 'snurr' : '');
    ikonEl.style.color = `var(--${farge})`;
    document.getElementById('pdf-export-status-text').textContent = text;
    document.getElementById('pdf-export-status-actions').innerHTML = actions
        .map(a => `<button class="btn ${a.cls}" data-action="${a.action}">${a.html}</button>`)
        .join('');
}

document.getElementById('lagre-pdf-btn').addEventListener('click', () => {
    if (!document.querySelector('#preview-container .preview-card')) {
        showToast(t('Ingen plan å lagre'), true);
        return;
    }
    openPdfExportModal();
});

document.getElementById('pdf-export-avbryt-btn').addEventListener('click', closePdfExportModal);

document.getElementById('pdf-export-status-actions').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'close') {
        closePdfExportModal();
    } else if (btn.dataset.action === 'open-file' && pdfExportLastPath) {
        try { await invokeCommand('apne_pdf_fil', { sti: pdfExportLastPath }); } catch (err) { /* ignorer */ }
    } else if (btn.dataset.action === 'open-folder' && pdfExportLastPath) {
        invokeCommand('vis_pdf_i_utforsker', { sti: pdfExportLastPath });
    }
});

// PDF-bildene sendes til Rust som base64, og sidene viser til dem med nøkkelen.
function pngBase64(canvas) { return canvas.toDataURL('image/png').split(',')[1] || null; }

let pdfBildeTeller = 0;
function leggTilPdfBilde(dataB64, bilderUt) {
    if (!dataB64) return null;
    const key = `bilde_${pdfBildeTeller++}`;
    bilderUt.push({ key, dataB64 });
    return key;
}

// Hver html2canvas-kjøring kloner hele dokumentet og koster ~0,2 s uansett hvor lite som tegnes.
// Derfor tegnes flere blokker (tittel + kort) i én kjøring, og hver blokk klippes ut som eget bilde.
// Gruppene holdes små så canvas ikke sprenger nettleserens grense (~16000 px).
const PDF_BLOKKER_PER_KJORING = 6;
const PDF_BILDESKALA = 2;   // ~300 dpi når kortbredden (1137 px) fyller A4-bredden i PDF-en

// Lenketeksten i en blokk som klikkbare områder, som andeler (0–1) av blokkens bredde og høyde. En lenke som
// brytes over flere linjer gir ett område per linje.
function lenkeOmraader(blokk) {
    const r = blokk.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return [];
    const omraader = [];
    blokk.querySelectorAll('.preview-lenke[data-url]').forEach(s => {
        for (const rc of s.getClientRects()) {
            if (rc.width <= 0 || rc.height <= 0) continue;
            omraader.push({
                x: (rc.left - r.left) / r.width, y: (rc.top - r.top) / r.height,
                b: rc.width / r.width, h: rc.height / r.height, url: s.dataset.url,
            });
        }
    });
    return omraader;
}

// lenkerUt: fylles med { bildenøkkel: [områder] } for blokkene som har lenker.
async function capturePdfBlokkgruppe(blokkHtml, widthPx, bg, bilderUt, lenkerUt) {
    const wrapper = utenforSkjermen(widthPx);
    wrapper.innerHTML = blokkHtml.join('');
    try {
        const canvas = await html2canvas(wrapper, {
            scale: PDF_BILDESKALA, backgroundColor: bg, logging: false, useCORS: true,
        });
        const toppRef = wrapper.getBoundingClientRect().top;
        const nokler = [];
        for (const blokk of wrapper.children) {
            const r = blokk.getBoundingClientRect();
            // Felles avrundede kanter mellom naboer, så det ikke oppstår glipe eller duplikat-linje.
            const sy = Math.round((r.top - toppRef) * PDF_BILDESKALA);
            const sh = Math.round((r.bottom - toppRef) * PDF_BILDESKALA) - sy;
            if (sh <= 0) { nokler.push(null); continue; }
            const del = document.createElement('canvas');
            del.width = canvas.width;
            del.height = sh;
            del.getContext('2d').drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);
            const key = leggTilPdfBilde(pngBase64(del), bilderUt);
            nokler.push(key);
            if (key) {
                const omraader = lenkeOmraader(blokk);
                if (omraader.length > 0) lenkerUt[key] = omraader;
            }
        }
        return nokler;
    } finally {
        wrapper.remove();
    }
}

async function capturePdfBlokker(blokkHtml, widthPx, bg, bilderUt, lenkerUt) {
    const nokler = [];
    for (let i = 0; i < blokkHtml.length; i += PDF_BLOKKER_PER_KJORING) {
        nokler.push(...await capturePdfBlokkgruppe(blokkHtml.slice(i, i + PDF_BLOKKER_PER_KJORING), widthPx, bg, bilderUt, lenkerUt));
    }
    return nokler;
}

function fagKortSideHtml(plan, hideHeader) {
    if (plan._stabel) {
        // Stabel med flere uker: fagnavnet bare på første kort, og ingen fagnavn med «Skjul header».
        return `<div>${buildCardHtml(plan, false, { visFag: plan._forste && !hideHeader, lenkeNr: false })}</div>`;
    }
    const fagLabelHtml = hideHeader
        ? `<div style="font-family:var(--font); font-weight:700; font-size:15px; color:#0f172a; margin-bottom:6px;">${escHtml(plan.fag)}</div>`
        : '';
    return `<div>${fagLabelHtml}${buildCardHtml(plan, hideHeader, { lenkeNr: false })}</div>`;
}

// «4.–22. januar 2027», til toppen av PDF-ene.
function pdfDatoer(fra, til, aar, sprak, tilAar = aar) {
    return ukeDatoer(fra, aar, til, sprak, { day: 'numeric', month: 'long', year: 'numeric' }, tilAar);
}

// Toppen av PDF-en: logoen til venstre, så tittel og datoer. Fargene står fast, så den blir lik i mørk utgave.
function pdfToppHtml(tittel, undertittel) {
    return `<div class="pdf-topp">
        <svg width="50" height="50" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect x="18.5" y="20" width="8" height="23" rx="2.5" fill="#faa61a"/><rect x="28" y="8" width="8" height="35" rx="2.5" fill="#3ba55c"/><rect x="37.5" y="14" width="8" height="29" rx="2.5" fill="#e67e22"/><path d="M8 30v12a13 13 0 0013 13h22a13 13 0 0013-13V30" fill="none" stroke="#1e293b" stroke-width="7.5" stroke-linecap="round"/></svg>
        <div><div class="pdf-tittel">${escHtml(tittel)}</div><div class="pdf-datoer">${escHtml(undertittel)}</div></div>
    </div>`;
}

// Logoen er lik hver gang, så bildet lages én gang og gjenbrukes.
let footerBildeData = null;
async function footerBildeNokkel(bilderUt) {
    if (!footerBildeData) {
        const beholder = utenforSkjermen(260);
        beholder.innerHTML = '<div style="display:inline-block; font:600 11px var(--font); color:#566265;">UkeplanLager</div>';
        try {
            footerBildeData = pngBase64(await html2canvas(beholder.firstElementChild, { scale: PDF_BILDESKALA, backgroundColor: null, logging: false, useCORS: true }));
        } finally {
            beholder.remove();
        }
    }
    return leggTilPdfBilde(footerBildeData, bilderUt);
}

function visPdfFeil(e) {
    showPdfExportStatus({
        icon: 'warn', farge: 'feil',
        text: t('Kunne ikke lagre PDF: {feil}', { feil: e.message || e }),
        actions: [{ action: 'close', cls: '', html: t('Lukk') }],
    });
}

// Lager PDF-en og spør hvor den skal lagres. Brukes av både Visning og Tidslinje, så PDF-ene blir like.
async function lagrePdf({ overskrift, datoer, filnavn, planer, hideHeader = false }) {
    // Tittel og alle kort tegnes samlet (få html2canvas-kjøringer), og klippes til ett bilde hver.
    // Lenker i planene blir klikkbare områder over kortbildet.
    const bilder = [];
    const lenkerPerBilde = {};
    const nokler = await capturePdfBlokker(
        [pdfToppHtml(overskrift, datoer), ...planer.map(p => fagKortSideHtml(p, hideHeader))],
        UKEPLAN_KORTBREDDE, '#ffffff', bilder, lenkerPerBilde);
    const tittelKey = nokler[0];
    // Uker i en stabel ligger inntil hverandre i PDF-en, som i visningen.
    const sider = planer
        .map((p, i) => ({ key: nokler[i + 1], tett: !!p._stabel && !p._forste, lenker: lenkerPerBilde[nokler[i + 1]] || [] }))
        .filter(s => s.key);

    if (sider.length === 0) {
        showPdfExportStatus({
            icon: 'warn', farge: 'feil',
            text: t('Kunne ikke generere sidebilder for PDF-en.'),
            actions: [{ action: 'close', cls: '', html: t('Lukk') }],
        });
        return;
    }

    const footerKey = await footerBildeNokkel(bilder);

    const result = await invokeCommand('lagre_forhandsvisning_som_pdf', {
        tittel: t('Lagre som PDF'), filnavn, sider, bilder, tittelKey, footerKey
    });

    if (result) {
        pdfExportLastPath = result;
        showPdfExportStatus({
            icon: 'ok', farge: 'ok',
            text: t('Lagret: {sti}', { sti: result }),
            actions: [
                { action: 'open-folder', cls: 'btn-secondary', html: ikon('dir') + t('Åpne mappe') },
                { action: 'open-file', cls: 'btn-primary', html: ikon('pdf') + t('Åpne fil') },
                { action: 'close', cls: '', html: t('Lukk') },
            ],
        });
    } else {
        // result === null betyr at brukeren avbrøt lagre-dialogen — ingen feilmelding.
        closePdfExportModal();
    }
}

document.getElementById('pdf-export-start-btn').addEventListener('click', async () => {
    const checkboxes = Array.from(document.querySelectorAll('.pdf-export-fag-checkbox:checked'));
    if (checkboxes.length === 0) {
        showToast(t('Velg minst ett fag'), true);
        return;
    }

    const fagNavn = checkboxes.map(cb => cb.dataset.fag);
    const { uke, aar } = lesUke('preview-');
    const hideHeader = document.getElementById('toggle-hide-header').checked;

    showPdfExportStatus({ icon: 'spin', farge: 'hoved', text: t('Genererer PDF...'), actions: [] });

    try {
        // Samme regel som i visningen: fag med periodeplan (egne bokser) får hele perioden, de andre bare uka.
        const plansPerFag = await Promise.all(fagNavn.map(fag => hentVisningsBokser(fag, Number(aar), Number(uke))));
        const gyldigePlaner = plansPerFag.flat();

        if (gyldigePlaner.length === 0) {
            showPdfExportStatus({
                icon: 'warn', farge: 'varsel',
                text: t('Ingen ukeplaner funnet for de valgte fagene denne uken.'),
                actions: [{ action: 'close', cls: '', html: t('Lukk') }],
            });
            return;
        }

        // Tittelsiden viser den valgte uka, eller periodens intervall når alle fagene som kommer med i PDF-en
        // (de uten ukeplan denne uka teller ikke) har samme periodeplan.
        // Er et fag en felles boks, kommer intervallet fram i kort-headeren via buildCardHtml.
        const intervaller = fagNavn
            .filter((fag, i) => plansPerFag[i].length > 0)
            .map(fag => hentPeriodeIntervall(fag, Number(aar), Number(uke)));
        const felles = intervaller[0];
        const { fra, til } = felles && intervaller.every(i => i && i.fra === felles.fra && i.til === felles.til)
            ? felles : { fra: uke, til: uke };
        const ukeTekst = fra === til ? String(fra) : `${fra}–${til}`;
        const sprak = fellesSprak(fagNavn.filter((fag, i) => plansPerFag[i].length > 0));

        await lagrePdf({
            overskrift: t('Uke {uke}', { uke: ukeTekst }, sprak), datoer: pdfDatoer(fra, til, aar, sprak),
            filnavn: t('Ukeplan - Uke{uke}.pdf', { uke: ukeTekst.replace('–', '-') }, sprak), planer: gyldigePlaner, hideHeader
        });
    } catch (e) { visPdfFeil(e); }
});

document.getElementById('kopier-bilde-btn').addEventListener('click', () => {
    const kort = document.querySelector('#preview-container > .preview-stabel, #preview-container > .preview-card');
    if (!kort) return showToast(t('Ingen plan å kopiere'), true);
    kopierKortBilde(kort, document.getElementById('preview-fag-select').value);
});

/* ---------- Arkiv: søk og tidslinje ----------
   Planene hentes når siden åpnes, og filtreres her. Skoleåret regnes ut fra uka, ikke fra faget: et fag kan ha
   planer fra flere skoleår. */
let arkivPlaner = [];   // planer med innhold i fagene man har, i stigende rekkefølge per fag

async function hentArkiv() {
    const sett = await Promise.all(currentFagData.map(f => invokeCommand('hent_planer_for_fag', { fag: f.navn })));
    return slaSammenPerioder(sett.flat().filter(harInnhold));
}

function skoleaarForPlan(p) { return skoleaarForUke(p.uke, p.år); }
function ukeForPlan(p) { return p._periode && p._periode.startUke !== p._periode.sluttUke ? `${p._periode.startUke}–${p._periode.sluttUke}` : `${p.uke}`; }
function datoerForPlan(p) { return p._periode ? ukeDatoer(p._periode.startUke, p.år, p._periode.sluttUke) : ukeDatoer(p.uke, p.år); }

// Skoleårene man kan velge, nyeste først. Starter på det aktive, og husker valget til man bytter aktivt skoleår.
function fyllSkoleaarvalg(select, medAlle) {
    const forrige = select.dataset.aktivt === currentSchoolYear ? select.value : currentSchoolYear;
    const lagrede = JSON.parse(localStorage.getItem('availableSchoolYears')) || [];
    const alle = new Set([...lagrede, currentSchoolYear, ...currentFagData.map(f => f.skoleaar), ...arkivPlaner.map(skoleaarForPlan)]);
    select.replaceChildren(...[...alle].filter(Boolean).sort().reverse().map(a => new Option(a, a)));
    if (medAlle) select.append(new Option(t('Alle skoleår'), ''));
    select.value = forrige;
    select.dataset.aktivt = currentSchoolYear;
}

// Fagene man har dette skoleåret, eller har skrevet planer i.
function fagISkoleaar(skoleaar) {
    if (!skoleaar) return currentFagData;
    const medPlan = new Set(arkivPlaner.filter(p => skoleaarForPlan(p) === skoleaar).map(p => p.fag));
    return currentFagData.filter(f => f.skoleaar === skoleaar || medPlan.has(f.navn));
}

function brukPlanTekst() { return t('Bruk i uke {uke}', { uke: document.getElementById('uke-input').value }); }

async function apneSok() {
    const gjelder = nyKjoring('sok');
    try {
        const planer = await hentArkiv();
        if (!gjelder()) return;
        arkivPlaner = planer;
    } catch (e) {
        console.error(e);
        if (gjelder()) document.getElementById('sok-resultat-container').innerHTML = `<p class="info-tekst">${t('Feil ved søk.')}</p>`;
        return;
    }
    fyllSkoleaarvalg(document.getElementById('sok-skoleaar'), true);
    fyllSokFag();
    visSoketreff();
    document.getElementById('sok-tekst').focus();
}

function fyllSokFag() {
    const s = document.getElementById('sok-fag'), aar = document.getElementById('sok-skoleaar').value, forrige = s.value;
    fyllFagvalg(s, fagISkoleaar(aar), !aar);
    s.prepend(new Option(t('Alle fag'), ''));
    s.value = forrige;
    if (s.selectedIndex < 0) s.value = '';
}

// Teksten slik man leser den, uten HTML og bilder.
function lesbarTekst(html) {
    if (!html) return '';
    const dok = new DOMParser().parseFromString(html.replace(/ src="[^"]*"/g, '').replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/gi, ' $&'), 'text/html');
    return dok.body.textContent.replace(/\s+/g, ' ').trim();
}

// Teksten med søkeordene merket. Lang tekst kortes ned til stedet der det første ordet står.
function merkTreff(tekst, ord, maks = Infinity) {
    const forste = ord.map(o => tekst.toLowerCase().indexOf(o)).filter(i => i >= 0).sort((a, b) => a - b)[0] ?? 0;
    const start = tekst.length > maks ? Math.max(0, forste - 40) : 0;
    const utdrag = `${start ? '…' : ''}${tekst.slice(start, start + maks)}${start + maks < tekst.length ? '…' : ''}`;
    if (!ord.length) return escHtml(utdrag);
    const monster = new RegExp(`(${ord.map(o => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return utdrag.split(monster).map((del, i) => i % 2 ? `<mark>${escHtml(del)}</mark>` : escHtml(del)).join('');
}

const SOK_MAKS_TREFF = 200;
function visSoketreff() {
    const c = document.getElementById('sok-resultat-container');
    const fag = document.getElementById('sok-fag').value, skoleaar = document.getElementById('sok-skoleaar').value;
    const ord = document.getElementById('sok-tekst').value.toLowerCase().split(/\s+/).filter(Boolean);
    // Alle ordene må finnes i planen, men ikke ved siden av hverandre.
    const treff = arkivPlaner.filter(p => {
        if ((fag && p.fag !== fag) || (skoleaar && skoleaarForPlan(p) !== skoleaar)) return false;
        if (!ord.length) return true;
        p._tekst ??= lesbarTekst(`${p.aktivitet || ''} ${p.arbeidskrav || ''}`);
        const alt = `${p.tema || ''} ${p._tekst}`.toLowerCase();
        return ord.every(o => alt.includes(o));
    }).sort((a, b) => b.år - a.år || b.uke - a.uke);

    const antall = treff.length;
    c.innerHTML = `<p class="mut" role="status">${antall === 0 ? (ord.length ? t('Ingen treff. Prøv et kortere ord, et annet fag eller et annet skoleår.') : t('Ingen ukeplaner her ennå.'))
        : antall === 1 ? t('1 ukeplan')
        : antall > SOK_MAKS_TREFF ? t('{antall} ukeplaner. Viser de {maks} nyeste', { antall, maks: SOK_MAKS_TREFF })
        : t('{antall} ukeplaner', { antall })}</p>`;
    const liste = document.createElement('div');
    liste.className = 'liste';
    treff.slice(0, SOK_MAKS_TREFF).forEach(p => {
        const rad = document.createElement('div');
        const iTeksten = ord.length && ord.some(o => p._tekst.toLowerCase().includes(o));
        rad.innerHTML = `<div class="it"><div class="nr"><b>${t('Uke {uke}', { uke: ukeForPlan(p) })}</b><p class="mut">${datoerForPlan(p)}</p></div><div><b>${p.tema ? merkTreff(p.tema, ord) : t('Uten tema')}</b><p class="mut">${escHtml(p.fag)}${skoleaar ? '' : `, ${skoleaarForPlan(p)}`}</p>${iTeksten ? `<p class="utdrag">${merkTreff(p._tekst, ord, 160)}</p>` : ''}</div><button type="button" class="btn">${t('Vis')}</button><button type="button" class="btn btn-secondary">${ikon('copy')}${escHtml(brukPlanTekst())}</button></div>`;
        const [vis, bruk] = rad.querySelectorAll('.btn');
        vis.onclick = () => {
            const apen = rad.querySelector('.it-kort');
            if (apen) apen.remove();
            else rad.insertAdjacentHTML('beforeend', `<div class="it-kort">${buildCardHtml(p)}</div>`);
            vis.textContent = apen ? t('Vis') : t('Lukk');
        };
        bruk.onclick = () => brukPlan(p);
        liste.appendChild(rad);
    });
    c.appendChild(liste);
}
document.getElementById('sok-tekst').addEventListener('input', visSoketreff);
document.getElementById('sok-fag').addEventListener('change', visSoketreff);
document.getElementById('sok-skoleaar').addEventListener('change', () => { fyllSokFag(); visSoketreff(); });

// ---------- Tidslinje ----------
const TL = Object.fromEntries(['fag', 'skoleaar', 'fra', 'til', 'hurtig', 'antall', 'liste'].map(n => [n, document.getElementById(`tidslinje-${n}`)]));
let tidslinjeValg = '8';   // hurtigvalget som er i bruk, eller '' når ukene er valgt selv

async function apneTidslinje() {
    const gjelder = nyKjoring('tidslinje');
    try {
        const planer = await hentArkiv();
        if (!gjelder()) return;
        arkivPlaner = planer;
    } catch (e) {
        console.error(e);
        if (gjelder()) TL.liste.innerHTML = `<p class="info-tekst">${t('Feil ved henting av tidslinje.')}</p>`;
        return;
    }
    const forrigeAar = TL.skoleaar.value;
    fyllSkoleaarvalg(TL.skoleaar, false);
    fyllTidslinjeFag();
    if (forrigeAar !== TL.skoleaar.value) fyllTidslinjeUker();
    else if (tidslinjeValg) velgSisteUker(tidslinjeValg);
    tegnTidslinje();
}

// Samme fag som sist, ellers faget som er åpent i Planlegger.
function fyllTidslinjeFag() {
    const forrige = TL.fag.value || document.getElementById('fag-select').value;
    fyllFagvalg(TL.fag, fagISkoleaar(TL.skoleaar.value));
    TL.fag.value = forrige;
    if (TL.fag.selectedIndex < 0) TL.fag.selectedIndex = 0;
}

function fyllTidslinjeUker() {
    const uker = ukerISkoleaar(TL.skoleaar.value);
    [TL.fra, TL.til].forEach(s => s.replaceChildren(...uker.map(([uke, aar]) => new Option(`${t('Uke {uke}', { uke })}, ${ukeDatoer(uke, aar)}`, `${aar}-${uke}`))));
    velgSisteUker(tidslinjeValg || 'alle');
}

// Ukene fram til og med denne. Et annet skoleår enn det vi er i, har ingen «siste uker» og vises helt.
function velgSisteUker(antall) {
    const naa = isoUke(), idag = [...TL.til.options].findIndex(o => o.value === `${naa.aar}-${naa.uke}`);
    TL.hurtig.querySelectorAll('.btn').forEach(b => { b.disabled = idag < 0 && b.dataset.uker !== 'alle'; });
    tidslinjeValg = antall;
    const alle = antall === 'alle' || idag < 0;
    TL.til.selectedIndex = alle ? TL.til.options.length - 1 : idag;
    TL.fra.selectedIndex = alle ? 0 : Math.max(0, idag - Number(antall) + 1);
}

// Planene i valgt fag og ukeintervall, eldste først. En periode er med når en av ukene i den er det.
function tidslinjePlaner() {
    const tall = (aar, uke) => Number(aar) * 100 + Number(uke);
    const fra = tall(...TL.fra.value.split('-')), til = tall(...TL.til.value.split('-'));
    return arkivPlaner.filter(p => p.fag === TL.fag.value
        && tall(p.år, p._periode?.sluttUke ?? p.uke) >= fra && tall(p.år, p._periode?.startUke ?? p.uke) <= til);
}

function tegnTidslinje() {
    const planer = tidslinjePlaner(), naa = isoUke();
    const helt = tidslinjeValg === 'alle' || (TL.fra.selectedIndex === 0 && TL.til.selectedIndex === TL.til.options.length - 1);
    TL.hurtig.querySelectorAll('.btn').forEach(b => b.setAttribute('aria-pressed', helt ? b.dataset.uker === 'alle' : b.dataset.uker === tidslinjeValg));
    document.getElementById('tidslinje-pdf-btn').disabled = planer.length === 0;
    TL.antall.textContent = planer.length === 0 ? '' : planer.length === 1 ? t('1 ukeplan') : t('{antall} ukeplaner', { antall: planer.length });
    TL.liste.replaceChildren();
    if (planer.length === 0) {
        TL.liste.innerHTML = `<div class="tomt"><h3>${t(TL.fag.value ? 'Ingen ukeplaner i disse ukene' : 'Ingen fag registrert for dette skoleåret.')}</h3></div>`;
        return;
    }
    // Nyeste øverst: det man har jobbet med i det siste.
    [...planer].reverse().forEach(p => {
        const denne = p.år === naa.aar && naa.uke >= (p._periode?.startUke ?? p.uke) && naa.uke <= (p._periode?.sluttUke ?? p.uke);
        const rad = document.createElement('section');
        rad.className = 'tl-uke';
        rad.classList.toggle('denne', denne);
        rad.innerHTML = `<div class="tl-info"><h3>${t('Uke {uke}', { uke: ukeForPlan(p) })}</h3><p class="mut">${datoerForPlan(p)}</p>${denne ? `<p class="tl-denne">${t('Denne uken')}</p>` : ''}<button type="button" class="btn btn-small">${ikon('copy')}${escHtml(brukPlanTekst())}</button></div>${buildCardHtml(p, true)}`;
        rad.querySelector('.btn').onclick = () => brukPlan(p);
        TL.liste.appendChild(rad);
    });
}

TL.fag.addEventListener('change', tegnTidslinje);
TL.skoleaar.addEventListener('change', () => { fyllTidslinjeFag(); fyllTidslinjeUker(); tegnTidslinje(); });
[TL.fra, TL.til].forEach(s => s.addEventListener('change', () => {
    tidslinjeValg = '';
    // «Fra» kan ikke være etter «til»: den andre følger med.
    if (TL.fra.selectedIndex > TL.til.selectedIndex) (s === TL.fra ? TL.til : TL.fra).selectedIndex = s.selectedIndex;
    tegnTidslinje();
}));
TL.hurtig.addEventListener('click', (e) => {
    const b = e.target.closest('.btn');
    if (b) { velgSisteUker(b.dataset.uker); tegnTidslinje(); }
});

document.getElementById('tidslinje-pdf-btn').addEventListener('click', async () => {
    const planer = tidslinjePlaner(), fag = TL.fag.value, sprak = sprakForFag(fag);
    if (planer.length === 0) return;
    const [fraAar, fra] = TL.fra.value.split('-').map(Number), [tilAar, til] = TL.til.value.split('-').map(Number);
    const overskrift = t('{fag}, uke {uker}', { fag, uker: fra === til && fraAar === tilAar ? fra : `${fra}–${til}` }, sprak);
    document.getElementById('modal-pdf-export').style.display = 'grid';
    showPdfExportStatus({ icon: 'spin', farge: 'hoved', text: t('Genererer PDF...'), actions: [] });
    try {
        await lagrePdf({
            overskrift, datoer: pdfDatoer(fra, til, fraAar, sprak, tilAar),
            filnavn: `${overskrift.replace('–', '-').replace(/[\\/:*?"<>|]/g, '-')}.pdf`,
            planer: planer.map((p, i) => ({ ...p, _stabel: true, _forste: i === 0 }))
        });
    } catch (e) { visPdfFeil(e); }
});

function initDate() {
    const naa = isoUke(), { uke, aar } = flyttUke(naa.uke, naa.aar, 1);
    document.getElementById('uke-display').textContent = uke;
    document.getElementById('uke-input').value = uke;
    document.getElementById('aar-input').value = aar;
    visUkestatus('editor', appSprak);
}

/* ---------- Endringslogg og «Hva er nytt» ---------- */
const CHANGELOG_TYPES = {
    'Nyhet': 'nyhet',
    'Feilretting': 'feilretting',
    'Forbedring': 'forbedring',
    'Stabilitet': 'stabilitet',
};
const LAST_SEEN_VERSION_KEY = 'ukeplan_last_seen_version';

let changelogCache = null;
async function loadChangelog() {
    if (changelogCache) return changelogCache;
    const res = await fetch('changelog.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    changelogCache = Array.isArray(data.versions) ? data.versions : [];
    return changelogCache;
}

function changelogBadge(type) {
    const badge = document.createElement('span');
    badge.className = 'cl-badge cl-badge--' + (CHANGELOG_TYPES[type] || 'forbedring');
    badge.textContent = t(type);
    return badge;
}

// Bygger én rad per endring. "Nyhet" sorteres alltid øverst når sortNyhetFirst er satt.
function renderChangelogEntries(container, entries, sortNyhetFirst) {
    const list = sortNyhetFirst
        ? [...entries].sort((a, b) => (b.type === 'Nyhet' ? 1 : 0) - (a.type === 'Nyhet' ? 1 : 0))
        : entries;
    list.forEach(entry => {
        const row = document.createElement('div');
        row.className = 'cl-entry';
        row.appendChild(changelogBadge(entry.type));
        const text = document.createElement('div');
        text.className = 'cl-entry-text';
        const strong = document.createElement('strong');
        strong.textContent = entry.title;
        text.appendChild(strong);
        if (entry.description) {
            text.appendChild(document.createTextNode(': ' + entry.description));
        }
        row.appendChild(text);
        container.appendChild(row);
    });
}

async function renderChangelog() {
    const el = document.getElementById('changelog-list');
    el.innerHTML = `<p class="info-tekst">${t('Laster endringslogg...')}</p>`;
    let versions;
    try {
        versions = await loadChangelog();
    } catch (e) {
        console.error('Kunne ikke laste changelog.json:', e);
        el.innerHTML = `<p class="info-tekst">${t('Kunne ikke laste endringsloggen.')}</p>`;
        return;
    }
    if (!versions.length) {
        el.innerHTML = `<p class="info-tekst">${t('Ingen endringer registrert enda.')}</p>`;
        return;
    }
    el.innerHTML = '';
    versions.forEach((v, idx) => {
        const card = document.createElement('div');
        card.className = 'cl-card';

        const head = document.createElement('div');
        head.className = 'cl-card-head';
        const title = document.createElement('div');
        title.className = 'cl-card-title';
        title.textContent = t('Versjon {versjon}', { versjon: v.version });
        if (idx === 0) {
            const pill = document.createElement('span');
            pill.className = 'cl-pill';
            pill.textContent = t('Nyeste');
            title.appendChild(pill);
        }
        const date = document.createElement('div');
        date.className = 'cl-card-date';
        date.textContent = langDato(v.date);
        head.appendChild(title);
        head.appendChild(date);
        card.appendChild(head);

        const body = document.createElement('div');
        body.className = 'cl-card-body';
        renderChangelogEntries(body, v.entries || [], false);
        card.appendChild(body);

        el.appendChild(card);
    });
}

function langDato(iso) {
    return iso ? new Date(iso + 'T12:00').toLocaleDateString(SPRAK[appSprak].locale, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

function showWhatsNew(versionBlock) {
    const list = document.getElementById('whats-new-list');
    list.innerHTML = '';
    document.getElementById('whats-new-version').textContent = t('Nytt i versjon {versjon}', { versjon: versionBlock.version }) + `${versionBlock.date ? ', ' + langDato(versionBlock.date) : ''}`;
    renderChangelogEntries(list, versionBlock.entries || [], true);
    document.getElementById('modal-whats-new').style.display = 'grid';
}

// Åpnes manuelt fra "Om..."-visningen. Viser alltid øverste (nyeste) blokk.
async function openLatestWhatsNew() {
    try {
        const versions = await loadChangelog();
        if (versions.length) showWhatsNew(versions[0]);
    } catch (e) {
        console.error('Kunne ikke laste changelog.json:', e);
    }
}

// Kalles når ukeplanene er åpnet. Viser hva som er nytt første gang en ny versjon starter. De som kommer fra en
// versjon før 3.0, får velkomstvinduet i stedet for den vanlige listen.
async function visNyttEtterOppdatering() {
    let ver, sist = null;
    try { ver = await window.__TAURI__.app.getVersion(); } catch (e) { return console.error(e); }
    try { sist = localStorage.getItem(LAST_SEEN_VERSION_KEY); localStorage.setItem(LAST_SEEN_VERSION_KEY, ver); } catch (e) { console.error(e); }
    if (sist === ver) return;
    // Uten en husket versjon er det enten en ny installasjon, eller en gammel versjon som ikke lagret den.
    const fraGammel = sist ? parseInt(sist) < 3 : startTilstand === 'klar' && currentFagData.length > 0;
    if (fraGammel && innstillinger['sett_v3'] !== 'ja') {
        settInnstilling('sett_v3', 'ja');
        return visVelkomst3();
    }
    // En ny bruker skal ikke få velkomstvinduet senere heller. Lagres i databasen, for localStorage kan gå tapt.
    if (!sist && !currentFagData.length) settInnstilling('sett_v3', 'ja');
    if (!sist) return;
    try {
        const versions = await loadChangelog();
        const block = versions.find(v => v.version === ver);
        if (block) showWhatsNew(block);
    } catch (e) {
        console.error('Kunne ikke laste changelog.json:', e);
    }
}

async function visVelkomst3() {
    document.getElementById('modal-v3').style.display = 'grid';
    document.getElementById('v3-ok-btn').focus();
    await visV3Lagring();
}

// Rådet om OneDrive nederst i velkomstvinduet. Vises bare når ukeplanene ikke ligger der allerede.
async function visV3Lagring() {
    const el = document.getElementById('v3-lagring');
    el.hidden = true;
    await updateDbPathDisplay();
    if (!dbSti || dbIOneDrive()) return;
    const forslag = (await invokeCommand('db_status')).onedrive;
    const ledig = forslag.some(o => o.finnes) ? null : forslag[0];
    const tittel = document.getElementById('v3-lagring-tittel'), tekst = document.getElementById('v3-lagring-tekst'), knapp = document.getElementById('v3-flytt-btn');
    tittel.textContent = t('Vi anbefaler å flytte ukeplanene til OneDrive');
    tekst.textContent = t('Nå ligger de bare på denne PC-en. Blir den ødelagt eller byttet ut, kan planene bli borte.') + ' '
        + (ledig ? t('I «{mappe}» har du alltid en kopi.', { mappe: ledig.navn })
            : forslag.length ? t('Det ligger allerede en database med ukeplaner i OneDrive, så velg selv hvilken du vil bruke.')
                : t('OneDrive er ikke satt opp på denne PC-en. Logg inn i OneDrive først, så kan du flytte planene under Innstillinger → Database.'));
    knapp.hidden = !forslag.length;
    knapp.disabled = false;
    knapp.innerHTML = ledig ? ikon('cloud') + t('Flytt til OneDrive') : ikon('cloud') + t('Åpne databaseinnstillingene');
    knapp.onclick = async () => {
        if (!ledig) { document.getElementById('modal-v3').style.display = 'none'; return switchView('settings-db'); }
        knapp.disabled = true;
        knapp.innerHTML = ikon('spin', 'snurr') + t('Flytter …');
        try {
            if (!await lagreUtestaende()) throw new Error(t('Det siste du skrev, er ikke lagret ennå'));
            await invokeCommand('move_db', { path: ledig.sti, bareNy: true });
            await updateDbPathDisplay();
            tittel.textContent = t('Ukeplanene ligger nå i OneDrive');
            tekst.textContent = t('Du trenger ikke gjøre noe mer. Den gamle filen ligger igjen på PC-en som en ekstra kopi.');
            knapp.hidden = true;
        } catch (e) {
            console.error(e);
            tekst.textContent = t('Fikk ikke flyttet ukeplanene. De ligger trygt der de var. Du kan prøve igjen, eller flytte dem senere under Innstillinger → Database. ({feil})', { feil: t(String(e.message || e)) });
            knapp.disabled = false;
            knapp.innerHTML = ikon('cloud') + t('Prøv igjen');
        }
    };
    el.hidden = false;
}
document.getElementById('v3-ok-btn').addEventListener('click', () => { document.getElementById('modal-v3').style.display = 'none'; });
document.getElementById('v3-alt-btn').addEventListener('click', () => { document.getElementById('modal-v3').style.display = 'none'; switchView('changelog'); });
document.getElementById('om-v3-btn').addEventListener('click', visVelkomst3);

document.getElementById('whats-new-ok-btn').addEventListener('click', () => {
    const modal = document.getElementById('modal-whats-new');
    modal.style.display = 'none';
});
document.getElementById('show-whats-new-btn').addEventListener('click', () => openLatestWhatsNew());

// ---------- Oppdatering ----------
// Varselet nede til høyre når en ny versjon er klar. «Senere» skjuler det til neste gang programmet starter.
let oppdaterer = false, utsattVersjon = null;

function visOppdatering(update) {
    const el = id => document.getElementById(id);
    const varsel = el('notification'), undertekst = el('notification-submessage'), knapp = el('restart-button'), senere = el('close-notification-btn');
    const framdrift = el('update-progress-container'), strek = el('update-progress-bar');
    el('notification-message').textContent = t('UkeplanLager {versjon} er klar', { versjon: update.version });
    undertekst.textContent = t('Det tar omtrent et minutt. Programmet starter på nytt når det er ferdig, og ukeplanene dine blir lagret først.');
    framdrift.style.display = 'none';
    strek.style.width = '0%';
    knapp.disabled = false;
    knapp.textContent = t('Oppdater nå');
    senere.style.display = '';
    senere.onclick = () => { utsattVersjon = update.version; varsel.style.display = 'none'; };
    varsel.style.display = 'flex';

    knapp.onclick = async () => {
        oppdaterer = true;
        knapp.disabled = true;
        senere.style.display = 'none';
        knapp.innerHTML = ikon('spin', 'snurr') + t('Oppdaterer …');
        undertekst.textContent = t('Lagrer ukeplanene …');
        let lastet = 0, totalt = 0;
        try {
            if (!await lagreUtestaende()) throw new Error('lagring');
            undertekst.textContent = t('Laster ned …');
            framdrift.style.display = 'block';
            await update.downloadAndInstall((event) => {
                if (event.event === 'Started') totalt = event.data.contentLength || 0;
                if (event.event === 'Progress' && totalt) {
                    lastet += event.data.chunkLength;
                    const prosent = Math.min(100, Math.round(lastet / totalt * 100));
                    strek.style.width = `${prosent}%`;
                    undertekst.textContent = t('Laster ned … {prosent} %', { prosent });
                }
                if (event.event === 'Finished') {
                    strek.style.width = '100%';
                    undertekst.textContent = t('Installerer. Programmet starter på nytt om litt.');
                }
            });
            await invokeCommand('restart_app');
        } catch (err) {
            console.error('Oppdateringsfeil:', err);
            oppdaterer = false;
            undertekst.textContent = err.message === 'lagring'
                ? t('Det siste du skrev, er ikke lagret ennå. Vent litt og prøv igjen.')
                : t('Oppdateringen gikk ikke. Sjekk at du er på nett, og prøv igjen. Programmet virker som før.');
            framdrift.style.display = 'none';
            knapp.disabled = false;
            knapp.textContent = t('Prøv igjen');
            senere.style.display = '';
        }
    };
}

async function checkTauriUpdate(manual = false) {
    if (oppdaterer) return;
    const knapp = document.getElementById('check-update-manual-btn'), status = document.getElementById('manual-update-status');
    const meld = (tekst, klasse = '') => { if (manual) { status.textContent = tekst; status.className = 'status ' + klasse; } };
    meld(t('Søker etter oppdateringer …'));
    knapp.disabled = manual;
    try {
        const update = await window.__TAURI__.updater.check();
        if (!update) meld(t('Du har den nyeste versjonen.'), 'status-ok');
        else {
            meld(t('Versjon {versjon} er klar. Trykk «Oppdater nå» nede til høyre.', { versjon: update.version }), 'status-ok');
            if (manual || update.version !== utsattVersjon) visOppdatering(update);
        }
    } catch (e) {
        console.error('Feil ved sjekk etter oppdatering:', e);
        meld(t('Fikk ikke sjekket. Er du på nett? Prøv igjen om litt.'), 'status-feil');
    } finally {
        knapp.disabled = false;
    }
}
// Mange lar programmet stå åpent i dagevis, så det sjekkes også underveis.
setInterval(() => checkTauriUpdate(), 4 * 60 * 60 * 1000);

document.getElementById('lisenstekster').addEventListener('toggle', async (e) => {
    const pre = e.target.querySelector('pre');
    if (!e.target.open || pre.textContent) return;
    try {
        const tekster = await Promise.all(['vendor/lisenser.txt', 'vendor/fonts/Inter-LICENSE.txt'].map(async f => (await fetch(f)).text()));
        pre.textContent = tekster.join('\n' + '='.repeat(70) + '\n\nInter\n\n');
    } catch (err) {
        console.error(err);
        pre.textContent = t('Kunne ikke hente lisenstekstene.');
    }
});

document.getElementById('check-update-manual-btn').addEventListener('click', () => {
    checkTauriUpdate(true);
});

/* ---------- Periodeplan med felles boks ----------
   Ukene deler innhold: en endring i én uke lagres i alle. Hver uke har likevel sin egen rad i databasen. */
let periodeUkerModus = 'ny';    // 'ny' | 'endre' | 'stabel'
let periodeEndrerId = null;      // periode_id ved 'endre'
let periodePendingUker = null;   // ventende valg mens kollisjonsdialogen er åpen
let sistePeriodeInfo = null;     // { periodeId, startUke, sluttUke } for gjeldende uke

function periodeEditorInnhold() {
    return {
        tema: document.getElementById('tema-input').value || null,
        aktivitet: feltHtml(quillAkt),
        arbeidskrav: feltHtml(quillKrav)
    };
}

function apnePeriodeUkerModal(modus, startUke, sluttUke, periodeId) {
    if (!activeEditorFag) { showToast(t('Velg et fag først'), true); return; }
    periodeUkerModus = modus;
    periodeEndrerId = periodeId || null;
    const gjeldendeUke = parseInt(document.getElementById('uke-input').value) || isoUke().uke;
    document.getElementById('modal-periode-uker-tittel').textContent = (modus === 'endre' || modus === 'stabel') ? t('Endre periodeplan') : t('Lag periodeplan');
    document.querySelector(`input[name="periode-modus"][value="${modus === 'endre' ? 'delt' : 'egne'}"]`).checked = true;
    oppdaterModusHint();
    document.getElementById('periode-uker-start').value = startUke || gjeldendeUke;
    document.getElementById('periode-uker-slutt').value = sluttUke || Math.min(gjeldendeUke + 3, 53);
    document.getElementById('periode-uker-status').textContent = '';
    document.getElementById('modal-periode-uker').style.display = 'grid';
}

// Forklarer hva et bytte av modus gjør med ukene som allerede har innhold.
function oppdaterModusHint() {
    const hint = document.getElementById('periode-modus-hint');
    const valgt = document.querySelector('input[name="periode-modus"]:checked')?.value;
    let tekst = '';
    if (periodeUkerModus === 'stabel' && valgt === 'delt') {
        tekst = t('Innholdet fra første uke i intervallet brukes for alle ukene. Du får bekrefte før innhold i de andre ukene overskrives.');
    } else if (periodeUkerModus === 'endre' && valgt === 'egne') {
        tekst = t('Koblingen fjernes. Hver uke beholder innholdet den har nå, og kan redigeres for seg.');
    }
    hint.textContent = tekst;
    hint.style.display = tekst ? '' : 'none';
}
document.querySelectorAll('input[name="periode-modus"]').forEach(r => r.addEventListener('change', oppdaterModusHint));

async function bekreftPeriodeUker() {
    const status = document.getElementById('periode-uker-status');
    const fag = activeEditorFag;
    const aar = Number(activeEditorAar) || new Date().getFullYear();
    const startUke = parseInt(document.getElementById('periode-uker-start').value);
    const sluttUke = parseInt(document.getElementById('periode-uker-slutt').value);

    if (!fag) { status.textContent = t('Velg et fag først.'); return; }
    if (!startUke || !sluttUke || startUke < 1 || sluttUke > 53) { status.textContent = t('Oppgi gyldige uker (1–53).'); return; }
    if (startUke > sluttUke) { status.textContent = t('Fra-uke kan ikke være etter til-uke.'); return; }

    if (!await lagreUtestaende()) { status.textContent = t('Fikk ikke lagret det du har skrevet. Prøv igjen.'); return; }

    // Egne bokser per uke: ingen delt innhold, så ingen kollisjonssjekk. Eksisterende
    // innhold i ukene vises og kan redigeres i hver sin boks.
    const valgtModus = document.querySelector('input[name="periode-modus"]:checked')?.value;
    if (valgtModus === 'egne') {
        if (sluttUke <= startUke) { status.textContent = t('Egne bokser trenger minst to uker.'); return; }
        if (sluttUke - startUke + 1 > STABEL_MAKS_UKER) { status.textContent = t('Maks {antall} uker om gangen', { antall: STABEL_MAKS_UKER }); return; }
        document.getElementById('modal-periode-uker').style.display = 'none';
        // Fra en eksisterende felles boks: fjern koblingen, ukene beholder innholdet sitt.
        if (periodeUkerModus === 'endre' && periodeEndrerId) {
            try {
                await invokeCommand('koble_fra_periode', { fag, ar: aar, periodeId: periodeEndrerId });
            } catch (e) {
                console.error(e);
                showToast(t('Kunne ikke fjerne kobling'), true);
                return;
            }
        }
        await aktiverStabel(fag, aar, startUke, sluttUke);
        return;
    }

    try {
        const kollisjon = await invokeCommand('sjekk_periode_kollisjon', {
            fag: fag, ar: aar, startUke: startUke, sluttUke: sluttUke,
            ekskluderPeriodeId: periodeUkerModus === 'endre' ? periodeEndrerId : null
        });
        const p = { modus: periodeUkerModus === 'endre' ? 'endre' : 'ny', fag, aar, startUke, sluttUke, periodeId: periodeEndrerId };
        if (periodeUkerModus === 'stabel') {
            // Fra egne bokser til felles boks: innholdet fra første uke i intervallet legges på alle ukene.
            const kilde = stabelRader.find(r => r.uke === startUke) || stabelRader[0];
            if (!kilde) { status.textContent = t('Fant ikke innhold å bruke.'); return; }
            p.fraStabel = true;
            p.innhold = {
                tema: kilde.tema.value || null,
                aktivitet: feltHtml(kilde.quillAkt),
                arbeidskrav: feltHtml(kilde.quillKrav)
            };
        }
        if (kollisjon && kollisjon.length > 0) {
            periodePendingUker = p;
            visPeriodeKollisjon(kollisjon);
        } else {
            await utforPeriode(p, []);
        }
    } catch (e) {
        console.error(e);
        status.textContent = t('Feil: {feil}', { feil: t(String(e)) });
    }
}

function visPeriodeKollisjon(uker) {
    const liste = document.getElementById('periode-kollisjon-liste');
    liste.innerHTML = '';
    uker.forEach(u => {
        const rad = document.createElement('label');
        rad.className = 'periode-kollisjon-rad';
        rad.innerHTML = `<input type="checkbox" value="${u}" checked><span>${t('Uke {uke} – overskriv eksisterende innhold', { uke: u })}</span>`;
        liste.appendChild(rad);
    });
    document.getElementById('modal-periode-uker').style.display = 'none';
    document.getElementById('modal-periode-kollisjon').style.display = 'grid';
}

async function utforPeriode(p, overskrivUker) {
    const innhold = p.innhold || periodeEditorInnhold();
    const args = {
        fag: p.fag, ar: p.aar,
        startUke: p.startUke, sluttUke: p.sluttUke,
        tema: innhold.tema, aktivitet: innhold.aktivitet, arbeidskrav: innhold.arbeidskrav,
        overskrivUker: overskrivUker
    };
    try {
        if (p.modus === 'endre') {
            await invokeCommand('endre_periode', { ...args, periodeId: p.periodeId });
        } else {
            await invokeCommand('opprett_periode', args);
        }
        document.getElementById('modal-periode-uker').style.display = 'none';
        document.getElementById('modal-periode-kollisjon').style.display = 'none';
        showToast(p.modus === 'endre' ? t('Periodeplanen oppdatert') : t('Periodeplan for uke {uker} opprettet', { uker: `${p.startUke}–${p.sluttUke}` }));
        if (p.fraStabel) {
            // Tilbake fra egne bokser til enkeltvisning, nå med felles boks for intervallet.
            await fjernStabelValg(p.fag, p.aar);
            skjulStabelEditor();
            document.getElementById('uke-input').value = p.startUke;
            document.getElementById('uke-display').textContent = p.startUke;
        }
        await loadPlan();
    } catch (e) {
        console.error(e);
        showToast(t('Feil ved lagring av periodeplan'), true);
    }
}

/* ---------- Periodeplan med egne bokser ----------
   Ukene er vanlige, uavhengige ukeplaner som vises under hverandre. Bare intervallet huskes, per fag og år. */
const STABEL_MAKS_UKER = 20;

function stabelNokkel(fag, aar) { return `stabel_${aar}_${fag}`; }

function hentLagretStabel(fag, aar) {
    try {
        const s = JSON.parse(innstillinger[stabelNokkel(fag, aar)] || 'null');
        if (s && s.fra >= 1 && s.til > s.fra && s.til <= 53) return { fra: s.fra, til: s.til };
    } catch (e) { /* ugyldig lagret verdi ignoreres */ }
    return null;
}

async function lagreStabelValg(fag, aar, fra, til) {
    await settInnstilling(stabelNokkel(fag, aar), JSON.stringify({ fra, til }));
}

async function fjernStabelValg(fag, aar) {
    await fjernInnstilling(stabelNokkel(fag, aar));
}

// Standardmal for en tom uke, som i loadPlan: dagsoverskrifter for aktivitet og leksedager for arbeidskrav.
// Tom linje mellom dagene kan slås av under Innstillinger → Skriving.
function linjeEtterDag() { return innstillinger['tom_linje'] === 'nei' ? ' \n' : ' \n\n'; }

function stabelMalAktivitet(quill, fag, cfg) {
    if (!fag || !fag.dager) return;
    fag.dager.forEach(d => {
        quill.insertText(quill.getLength() - 1, (cfg.days[d] || d) + (cfg.kolon || ':'), 'bold', true);
        quill.insertText(quill.getLength() - 1, linjeEtterDag(), 'bold', false);
    });
}

function stabelMalKrav(quill, fag, cfg, uke, aar) {
    if (!fag || !fag.leksedager) return;
    const nesteUke = flyttUke(uke, aar, 1).uke;
    const dayOrder = { "Mandag": 1, "Tirsdag": 2, "Onsdag": 3, "Torsdag": 4, "Fredag": 5, "Mandag (neste uke)": 6 };
    [...fag.leksedager].sort((a, b) => (dayOrder[a] || 99) - (dayOrder[b] || 99)).forEach(d => {
        const labelFunc = cfg.homeworkLabels[d];
        const label = typeof labelFunc === 'function' ? labelFunc(nesteUke)
            : typeof labelFunc === 'string' ? labelFunc
            : "Til " + d.toLowerCase() + ":";
        quill.insertText(quill.getLength() - 1, label, 'bold', true);
        quill.insertText(quill.getLength() - 1, linjeEtterDag(), 'bold', false);
    });
}

function byggStabelRad(uke, aar, plan, fag, cfg) {
    const rad = document.createElement('div');
    rad.className = 'editor-grid stabel-rad';
    rad.innerHTML = `
        <div class="k1"><div class="col-header">${cfg.editorHeaders.topic}</div><textarea class="tema stabel-tema" spellcheck="false" autocomplete="off" aria-label="${cfg.editorHeaders.topic}, ${cfg.editorHeaders.week} ${uke}"></textarea></div>
        <div class="k2"><div class="col-header">${cfg.editorHeaders.activities}</div><div class="stabel-akt"></div></div>
        <div class="k3"><div class="col-header">${cfg.editorHeaders.homework}</div><div class="stabel-krav"></div></div>`;

    const temaEl = rad.querySelector('.stabel-tema');
    temaEl.value = plan ? (plan.tema || '') : '';

    const qA = new Quill(rad.querySelector('.stabel-akt'), quillOptions);
    const qK = new Quill(rad.querySelector('.stabel-krav'), quillOptions);
    klargjorLenkeEditor(qA); klargjorLenkeEditor(qK);
    qA.root.setAttribute('spellcheck', 'false'); qK.root.setAttribute('spellcheck', 'false');
    leggTilSettInnKnapper(qA); leggTilSettInnKnapper(qK);
    flyttVerktoylinje(qA); flyttVerktoylinje(qK);

    if (plan && plan.aktivitet) qA.root.innerHTML = plan.aktivitet;
    else stabelMalAktivitet(qA, fag, cfg);
    if (plan && plan.arbeidskrav) qK.root.innerHTML = plan.arbeidskrav;
    else stabelMalKrav(qK, fag, cfg, uke, aar);

    const r = { uke, aar, tema: temaEl, quillAkt: qA, quillKrav: qK, dirty: false };
    const merkEndret = () => { if (isLoadingData) return; r.dirty = true; triggerAutoSave(); };
    temaEl.addEventListener('input', merkEndret);
    qA.on('text-change', (delta, oldDelta, source) => { if (source === 'user') merkEndret(); });
    qK.on('text-change', (delta, oldDelta, source) => { if (source === 'user') merkEndret(); });
    return { rad, r };
}

async function visStabelEditor(fagNavn, aar, fra, til) {
    const gjelder = nyKjoring('plan');
    isLoadingData = true;
    try {
        const fag = currentFagData.find(f => f.navn === fagNavn);
        const cfg = sprakConfigForFag(fagNavn);
        const uker = [];
        for (let u = fra; u <= til; u++) uker.push(u);

        const planer = await Promise.all(uker.map(u =>
            invokeCommand('hent_plan', { uke: u, ar: aar, fag: fagNavn })));

        if (!gjelder()) return;

        fjernStabelVerktoy();
        stabelState = { fag: fagNavn, aar, fra, til };
        stabelRader = [];
        const beholder = document.getElementById('stabel-editor');
        beholder.innerHTML = '';
        uker.forEach((u, i) => {
            const { rad, r } = byggStabelRad(u, aar, planer[i], fag, cfg);
            const strek = document.createElement('div');
            strek.className = 'stabel-uke';
            strek.textContent = `${cfg.editorHeaders.week} ${u}`;
            beholder.append(strek, rad);
            stabelRader.push(r);
        });

        beholder.style.display = '';
        document.getElementById('editor-grid-enkel').style.display = 'none';
        visVerktoylinje(stabelRader[0].quillAkt);
        // Knappene som bare gjelder én uke skjules mens flere uker redigeres.
        ENKELTUKE_KNAPPER.forEach(id => { document.getElementById(id).style.display = 'none'; });
        document.getElementById('editor-uke').classList.add('last');
        document.getElementById('stabel-banner-tekst').textContent =
            t('Periodeplan: egne bokser for uke {uker}. Hver uke lagres for seg.', { uker: `${fra}–${til}` });
        document.getElementById('stabel-chip-tekst').textContent = t('Periodeplan uke {uker}', { uker: `${fra}–${til}` });
        document.getElementById('stabel-banner').style.display = '';

        activeEditorFag = fagNavn;
        activeEditorUke = String(fra);
        activeEditorAar = String(aar);
        document.getElementById('uke-input').value = fra;
        // Egne bokser erstatter en eventuell felles-boks-banner (f.eks. rett etter «Vis alle uker under hverandre»).
        oppdaterPeriodeBanner(null);
        document.getElementById('uke-display').textContent = `${fra}–${til}`;
        document.querySelector('#editor-uke .uke-merke').textContent = '';
        document.querySelector('#editor-uke .uke-dato').textContent = ukeDatoer(fra, aar, til, sprakForFag(fagNavn));
        oppdaterFerdigstatus();
        ferdigLastet(...stabelRader.flatMap(r => [r.quillAkt, r.quillKrav]));
    } catch (e) {
        if (!gjelder()) return;
        console.error(e);
        skjulStabelEditor();
        ferdigLastet(quillAkt, quillKrav);
        activeEditorFag = null;
        sperrFelter(true);
        settLagretStatus('feil');
        showToast(t('Kunne ikke hente periodeplanen'), true);
    }
}

// Verktøylinjene til ukeradene ligger øverst i arket og må fjernes sammen med radene.
function fjernStabelVerktoy() {
    stabelRader.forEach(r => [r.quillAkt, r.quillKrav].forEach(q => q.getModule('toolbar').container.remove()));
}

function skjulStabelEditor() {
    if (stabelRader.length > 0) {
        fjernStabelVerktoy();
        visVerktoylinje(quillAkt);
    }
    stabelState = null;
    stabelRader = [];
    const beholder = document.getElementById('stabel-editor');
    beholder.innerHTML = '';
    beholder.style.display = 'none';
    const enkel = document.getElementById('editor-grid-enkel');
    enkel.style.display = '';
    ENKELTUKE_KNAPPER.forEach(id => { document.getElementById(id).style.display = ''; });
    document.getElementById('editor-uke').classList.remove('last');
    const banner = document.getElementById('stabel-banner');
    banner.style.display = 'none';
}

async function aktiverStabel(fag, aar, fra, til) {
    await lagreStabelValg(fag, aar, fra, til);
    await visStabelEditor(fag, aar, fra, til);
    showToast(t('Egne bokser for uke {uker}', { uker: `${fra}–${til}` }));
}

async function avsluttStabel() {
    if (!stabelState) return;
    const { fag, aar } = stabelState;
    if (!await lagreUtestaende()) return;
    await fjernStabelValg(fag, aar);
    skjulStabelEditor();
    await loadPlan();
}

async function lagreStabelRader() {
    const fag = stabelState.fag;
    for (const r of stabelRader.filter(r => r.dirty)) {
        r.dirty = false;
        try {
            await lagreUke({
                uke: r.uke, ar: r.aar, fag,
                tema: r.tema.value,
                aktivitet: feltHtml(r.quillAkt),
                arbeidskrav: feltHtml(r.quillKrav)
            });
        } catch (e) {
            r.dirty = true;
            throw e;
        }
    }
}

document.getElementById('stabel-endre-btn').addEventListener('click', () => {
    if (stabelState) apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
});
document.getElementById('stabel-delt-btn').addEventListener('click', () => {
    if (!stabelState) return;
    apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
    document.querySelector('input[name="periode-modus"][value="delt"]').checked = true;
    oppdaterModusHint();
});
document.getElementById('stabel-avslutt-btn').addEventListener('click', avsluttStabel);

function oppdaterPeriodeBanner(info) {
    const banner = document.getElementById('periode-banner');
    sistePeriodeInfo = info || null;

    // Uka vises som intervall når boksen gjelder flere uker.
    const ukeDisplay = document.getElementById('uke-display');
    if (info) {
        ukeDisplay.textContent = `${info.startUke}–${info.sluttUke}`;
    } else {
        if (activeEditorUke) ukeDisplay.textContent = activeEditorUke;
    }
    const valgt = lesUke(''), sprak = sprakForFag(document.getElementById('fag-select').value);
    document.querySelector('#editor-uke .uke-dato').textContent = info
        ? ukeDatoer(info.startUke, valgt.aar, info.sluttUke, sprak)
        : ukeDatoer(valgt.uke, valgt.aar, valgt.uke, sprak);

    if (!info) { banner.style.display = 'none'; return; }
    const uker = `${info.startUke}–${info.sluttUke}`;
    document.getElementById('periode-banner-tekst').textContent =
        t('Periodeplan for uke {uker}. Det du skriver, gjelder alle ukene.', { uker });
    document.getElementById('periode-chip-tekst').textContent = t('Periodeplan uke {uker}', { uker });
    banner.style.display = '';
}

function apnePeriodeFrakoblingModal() {
    if (!sistePeriodeInfo || !activeEditorFag) return;
    document.querySelector('#periode-frakobling-en-btn strong').textContent = t('Ta uke {uke} ut av periodeplanen', { uke: activeEditorUke });
    document.querySelector('#periode-frakobling-alle-btn strong').textContent =
        t('Oppløs hele periodeplanen (uke {uker})', { uker: `${sistePeriodeInfo.startUke}–${sistePeriodeInfo.sluttUke}` });
    document.getElementById('modal-periode-frakobling').style.display = 'grid';
}

async function utforFrakobling(kommando, args, melding) {
    document.getElementById('modal-periode-frakobling').style.display = 'none';
    try {
        await invokeCommand(kommando, args);
        showToast(melding);
        await loadPlan();
    } catch (e) {
        console.error(e);
        showToast(t('Kunne ikke fjerne kobling'), true);
    }
}

document.getElementById('periodeplan-btn').addEventListener('click', () => {
    if (stabelState) {
        apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
    } else if (sistePeriodeInfo) {
        apnePeriodeUkerModal('endre', sistePeriodeInfo.startUke, sistePeriodeInfo.sluttUke, sistePeriodeInfo.periodeId);
    } else {
        apnePeriodeUkerModal('ny');
    }
});
document.getElementById('periode-stabel-btn').addEventListener('click', async () => {
    if (!sistePeriodeInfo || !activeEditorFag) return;
    const { periodeId, startUke, sluttUke } = sistePeriodeInfo;
    if (sluttUke - startUke + 1 > STABEL_MAKS_UKER) { showToast(t('Maks {antall} uker om gangen', { antall: STABEL_MAKS_UKER }), true); return; }
    const fag = activeEditorFag;
    const aar = Number(activeEditorAar);
    if (!await lagreUtestaende()) return;
    try {
        await invokeCommand('koble_fra_periode', { fag, ar: aar, periodeId });
    } catch (e) {
        console.error(e);
        showToast(t('Kunne ikke fjerne kobling'), true);
        return;
    }
    oppdaterPeriodeBanner(null);
    await aktiverStabel(fag, aar, startUke, sluttUke);
});
document.getElementById('periode-endre-btn').addEventListener('click', () => {
    if (sistePeriodeInfo) apnePeriodeUkerModal('endre', sistePeriodeInfo.startUke, sistePeriodeInfo.sluttUke, sistePeriodeInfo.periodeId);
});
document.getElementById('periode-koble-fra-btn').addEventListener('click', apnePeriodeFrakoblingModal);
document.getElementById('periode-frakobling-avbryt-btn').addEventListener('click', () => {
    document.getElementById('modal-periode-frakobling').style.display = 'none';
});
document.getElementById('periode-frakobling-en-btn').addEventListener('click', () => {
    utforFrakobling('los_uke_fra_periode',
        { fag: activeEditorFag, ar: Number(activeEditorAar), uke: Number(activeEditorUke) },
        t('Uke {uke} er tatt ut av periodeplanen', { uke: activeEditorUke }));
});
document.getElementById('periode-frakobling-alle-btn').addEventListener('click', () => {
    if (!sistePeriodeInfo) return;
    utforFrakobling('koble_fra_periode',
        { fag: activeEditorFag, ar: Number(activeEditorAar), periodeId: sistePeriodeInfo.periodeId },
        t('Periodeplanen er oppløst'));
});
document.getElementById('periode-uker-avbryt-btn').addEventListener('click', () => {
    document.getElementById('modal-periode-uker').style.display = 'none';
});
document.getElementById('periode-uker-ok-btn').addEventListener('click', bekreftPeriodeUker);
document.getElementById('periode-kollisjon-avbryt-btn').addEventListener('click', () => {
    document.getElementById('modal-periode-kollisjon').style.display = 'none';
    periodePendingUker = null;
});
document.getElementById('periode-kollisjon-alle-btn').addEventListener('click', () => {
    document.querySelectorAll('#periode-kollisjon-liste input[type="checkbox"]').forEach(cb => cb.checked = true);
});
document.getElementById('periode-kollisjon-bekreft-btn').addEventListener('click', () => {
    if (!periodePendingUker) return;
    const valgte = [...document.querySelectorAll('#periode-kollisjon-liste input[type="checkbox"]:checked')].map(cb => Number(cb.value));
    utforPeriode(periodePendingUker, valgte);
    periodePendingUker = null;
});

/* ---------- Utseende og skriving ----------
   Valgene ligger i databasen (innstillinger). Utgaven speiles i localStorage, så index.html kan sette den før
   siden tegnes. */
const VALG_STANDARD = { utgave: 'lys', tekst: 'vanlig', tom_linje: 'ja', verktoy: 'ja', sprak: 'Bokmål' };
function valg(navn) { return innstillinger[navn] || VALG_STANDARD[navn]; }
const morkWindows = matchMedia('(prefers-color-scheme: dark)');

function brukValg() {
    const utgave = valg('utgave');
    const mork = utgave === 'mork' || (utgave === 'win' && morkWindows.matches);
    document.documentElement.dataset.theme = mork ? 'fjordnatt' : 'fjord';
    document.documentElement.dataset.tekst = valg('tekst');
    try { localStorage.setItem('ukeplan_utgave', utgave); } catch (e) { }
    document.getElementById('verktoy').style.display = valg('verktoy') === 'nei' ? 'none' : '';
    document.getElementById('valg-tom-linje').checked = valg('tom_linje') !== 'nei';
    document.getElementById('valg-verktoy').checked = valg('verktoy') !== 'nei';
    document.querySelectorAll('.segrad[data-valg] .btn').forEach(b => b.setAttribute('aria-pressed', valg(b.parentElement.dataset.valg) === b.dataset.verdi));
}
morkWindows.addEventListener('change', brukValg);
function settValg(navn, verdi) { settInnstilling(navn, verdi); brukValg(); }
document.querySelectorAll('.segrad[data-valg] .btn').forEach(b => b.addEventListener('click', () => settValg(b.parentElement.dataset.valg, b.dataset.verdi)));
document.getElementById('valg-tom-linje').addEventListener('change', (e) => settValg('tom_linje', e.target.checked ? 'ja' : 'nei'));
document.getElementById('valg-verktoy').addEventListener('change', (e) => settValg('verktoy', e.target.checked ? 'ja' : 'nei'));

/* ---------- Språk ----------
   Tekstene ligger i sprak.js. Et bytte laster siden på nytt, så alt tegnes på det nye språket. */
function speilSprak(sprak) {
    try { localStorage.setItem(SPRAK_SPEIL, sprak); return localStorage.getItem(SPRAK_SPEIL) === sprak; }
    catch (e) { return false; }
}

const sprakvalg = document.getElementById('setting-sprak');
sprakvalg.replaceChildren(...Object.entries(SPRAK).map(([verdi, s]) => new Option(s.navn, verdi)));
sprakvalg.value = appSprak;
sprakvalg.addEventListener('change', async () => {
    const nytt = sprakvalg.value;
    try {
        if (!await lagreUtestaende()) throw new Error('Det siste du skrev, er ikke lagret ennå');
        // Fag med det gamle språket er som regel satt før programmet kunne bytte språk, så spør om de skal følge med.
        const gamle = currentFagData.filter(f => f.sprak === appSprak);
        if (gamle.length && await spor({
            tittel: t('Skal fagene også bytte språk?'),
            tekst: t('Disse fagene står på {sprak}: {fag}. De kan følge språket i programmet i stedet. Dager og overskrifter i uker du allerede har skrevet i, endres ikke.', { sprak: t(appSprak), fag: gamle.map(f => f.navn).join(', ') }),
            ok: t('Ja, bytt fagene også'), avbryt: t('Nei, bare programmet')
        })) await invokeCommand('la_fag_folge_programmet', { sprak: appSprak });
        await invokeCommand('lagre_innstilling', { nokkel: 'sprak', verdi: nytt });
        speilSprak(nytt);
        sessionStorage.setItem('ukeplan_apne', 'settings-sprak');
        location.reload();
    } catch (e) {
        console.error(e);
        sprakvalg.value = appSprak;
        showToast(t('Kunne ikke bytte språk'), true);
    }
});

/* ---------- Oppstart ----------
   Programmet åpnes først når databasen er funnet. Er det ingen database ennå, velger læreren hvor planene skal
   ligge. Er databasen borte (for eksempel fordi OneDrive ikke har startet), sier vi fra og venter på den. */
let databaseVakt = null;

function visOppstart(status, nyStart = status.tilstand === 'ny') {
    const rot = document.getElementById('oppstart');
    const kort = (ikonNavn, tittel, tekst, handling, merke = '') => ({ ikonNavn, tittel, tekst, handling, merke });
    const velg = sti => () => brukDatabase(sti);
    const finnFil = kort('dir', t('Jeg har en database fra før'), t('Finn filen du har brukt tidligere, for eksempel på en annen disk.'), async () => {
        const sti = await invokeCommand('open_db_dialog');
        if (sti) await brukDatabase(sti);
    });
    let tittel, tekst, valgene, merknad = '';

    if (nyStart) {
        tittel = t('Hvor vil du lagre ukeplanene?');
        tekst = t('Du kan endre dette senere under Innstillinger → Database.');
        valgene = status.onedrive.map((o, i) => o.finnes
            ? kort('cloud', t('Fortsett med ukeplanene i OneDrive'), t('Fant ukeplaner i «{mappe}».', { mappe: o.navn }), velg(o.sti), t('Anbefalt'))
            : kort('cloud', t('Lagre i OneDrive'), t('Planene lagres i «{mappe}» og er trygge selv om PC-en krasjer.', { mappe: o.navn }), velg(o.sti), i === 0 && !status.onedrive.some(x => x.finnes) ? t('Anbefalt') : ''));
        // En database som allerede finnes, står øverst.
        valgene.sort((a, b) => (b.merke ? 1 : 0) - (a.merke ? 1 : 0));
        valgene.push(status.lokalFinnes
            ? kort('pc', t('Bruk ukeplanene på denne PC-en'), t('Det ligger ukeplaner lagret her fra før.'), velg(status.lokalSti))
            : kort('pc', t('Lagre på denne PC-en'), t('Planene ligger bare her. Krasjer PC-en, kan de bli borte.'), velg(status.lokalSti)));
        valgene.push(finnFil);
        if (status.onedrive.length === 0) merknad = t('Fant ikke OneDrive på denne PC-en. Vil du ha planene der, logger du inn på OneDrive i Windows først og åpner programmet på nytt.');
        if (status.tilstand !== 'ny') valgene.push(kort('undo', t('Tilbake'), t('Vent på databasen du har brukt til nå.'), () => visOppstart(status)));
    } else {
        tittel = status.tilstand === 'feil' ? t('Får ikke åpnet ukeplanene') : t('Finner ikke ukeplanene');
        tekst = t('Planene er ikke slettet av programmet. Ligger de i OneDrive, kan det hende at OneDrive ikke har startet ennå. Programmet prøver igjen av seg selv og åpner planene når filen er klar.');
        valgene = [{ ...finnFil, tittel: t('Finn filen'), tekst: t('Velg databasen selv hvis den er flyttet.') }];
        if (status.lokalFinnes) valgene.push(kort('pc', t('Åpne ukeplanene på denne PC-en'), t('Det ligger også en database lagret her.'), velg(status.lokalSti)));
        valgene.push(kort('plus', t('Velg et nytt sted'), t('Start med en ny database, eller bruk en annen.'), () => visOppstart(status, true)));
        merknad = status.feil ? t('Feilmelding: {feil}', { feil: status.feil }) : '';
    }

    rot.innerHTML = `<div><h2>${tittel}</h2><p class="mut">${tekst}</p></div>${!nyStart && status.sti ? `<div class="db-path-display">${escHtml(status.sti)}</div>` : ''}<div class="liste"></div><p class="mut">${escHtml(merknad)}</p><p class="status status-feil" role="alert"></p>`;
    valgene.forEach(v => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'oppstart-valg';
        b.innerHTML = `${ikon(v.ikonNavn)}<span><b>${escHtml(v.tittel)}</b><span class="mut">${escHtml(v.tekst)}</span></span>${v.merke ? `<span class="chip">${v.merke}</span>` : ''}`;
        b.onclick = v.handling;
        rot.querySelector('.liste').appendChild(b);
    });
    document.body.classList.add('i-oppstart');

    clearInterval(databaseVakt);
    if (status.tilstand !== 'ny') databaseVakt = setInterval(async () => {
        if ((await invokeCommand('db_status')).tilstand === 'klar') startProgram();
    }, 3000);
}

async function brukDatabase(sti) {
    try {
        await invokeCommand('set_db_path', { path: sti });
        await startProgram();
    } catch (e) {
        console.error(e);
        document.querySelector('#oppstart .status').textContent = t('Fikk ikke åpnet databasen her. Prøv et annet sted. ({feil})', { feil: e });
    }
}

let programStartet = false;
async function startProgram() {
    if (programStartet) return;
    programStartet = true;
    clearInterval(databaseVakt);
    document.body.classList.remove('i-oppstart');
    updateDbPathDisplay();
    await lastInnstillinger();
    // Databasen er fasit. Hører den til et annet språk enn det siden ble tegnet på, tegnes den på nytt.
    if (SPRAK[valg('sprak')] && valg('sprak') !== appSprak && speilSprak(valg('sprak'))) return location.reload();
    brukValg();
    lastVisningsvalg();
    try {
        await loadSubjects();
    } catch (e) {
        console.error('Feil ved oppstart:', e);
        showToast(t('Kunne ikke hente fagene'), true);
    }
    const apne = sessionStorage.getItem('ukeplan_apne');
    sessionStorage.removeItem('ukeplan_apne');
    if (apne) await switchView(apne);
    await visNyttEtterOppdatering();
}

let startTilstand = '';
async function initApp() {
    initSchoolYears();
    initDate();
    const status = await invokeCommand('db_status');
    startTilstand = status.tilstand;
    if (status.tilstand === 'klar') await startProgram();
    else visOppstart(status);

    try {
        const ver = await window.__TAURI__.app.getVersion();
        document.getElementById('app-version-badge').textContent = `v${ver}`;
        document.getElementById('sidebar-version').textContent = `v${ver}`;
        document.getElementById('topp-versjon').textContent = `v${ver}`;
        document.getElementById('dev-merke').hidden = !await invokeCommand('er_dev');
    } catch (e) { console.error(e); }
    checkTauriUpdate();
}

initApp();
