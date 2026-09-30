// Fast bredde på ukeplankortet i PDF-eksporten. Må holdes i synk med
// --ukeplan-kortbredde i styles.css slik at skjerm-snapshot og PDF blir like.
const UKEPLAN_KORTBREDDE = 1137;

async function invokeCommand(cmd, args) {
    if (window.__TAURI__ && window.__TAURI__.core) {
        return await window.__TAURI__.core.invoke(cmd, args);
    } else if (window.__TAURI__ && window.__TAURI__.tauri) {
        return await window.__TAURI__.tauri.invoke(cmd, args);
    }
    console.warn("Tauri miljø ikke funnet for kommando:", cmd);
    return null;
}

function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' toast-error' : '');
    toast.innerHTML = `<i class="fas ${isError ? 'fa-exclamation-circle' : 'fa-check-circle'}" style="color: ${isError ? '#ef4444' : '#43b581'};"></i><span>${message}</span>`;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('toast-visible'));
    setTimeout(() => {
        toast.classList.remove('toast-visible');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

let autoSaveTimer = null;
let isLoadingData = false;
let currentSchoolYear = "";
let activeEditorFag = null;
let activeEditorUke = null;
let activeEditorAar = null;
let isEditorDirty = false;
// Periodeplan med egne bokser per uke: { fag, aar, fra, til } mens den er aktiv.
let stabelState = null;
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

async function lastInnstillinger() {
    try { innstillinger = (await invokeCommand('hent_innstillinger')) || {}; } catch (e) { innstillinger = {}; }
    // Engangsflytting av periodeplan-intervaller som tidligere lå i localStorage.
    try {
        for (const key of Object.keys(localStorage).filter(k => k.startsWith('ukeplan_stabel_'))) {
            const m = key.match(/^ukeplan_stabel_(\d+)_(.+)$/);
            const verdi = localStorage.getItem(key);
            if (m && verdi && !innstillinger[`stabel_${m[1]}_${m[2]}`]) await settInnstilling(`stabel_${m[1]}_${m[2]}`, verdi);
            localStorage.removeItem(key);
        }
    } catch (e) { /* ikke kritisk */ }
}

// --- INITIERING ---
// VIKTIG FIX: Alt som skal skje ved oppstart legges her for å sikre at knappene fungerer
window.addEventListener('DOMContentLoaded', () => {
    console.log("App initialiserer...");
    fixLogoPath();
    initSchoolYears();
    updateDbPathDisplay();

    // VINDUSKONTROLLER (Flyttet hit for å garantere at de virker)
    const minBtn = document.getElementById('min-btn');
    const maxBtn = document.getElementById('max-btn');
    const closeBtn = document.getElementById('close-btn');

    if (minBtn) minBtn.addEventListener('click', () => invokeCommand('app_minimize'));
    if (maxBtn) maxBtn.addEventListener('click', () => invokeCommand('app_maximize'));
    if (closeBtn) closeBtn.addEventListener('click', () => invokeCommand('app_close'));
});

// --- SKOLEÅR LOGIKK ---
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
    if (!sel) return;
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
        if (autoSaveTimer || isEditorDirty) {
            if (autoSaveTimer) clearTimeout(autoSaveTimer);
            autoSaveTimer = null;
            if (activeEditorFag) await utførLagring(false);
        }
        currentSchoolYear = sel.value;
        localStorage.setItem('skoleaar', currentSchoolYear);
        loadSubjects();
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

        status.textContent = `Opprettet!`;
        status.style.color = "#43b581";
    } else {
        status.textContent = "Finnes allerede.";
        status.style.color = "#e74c3c";
    }
    setTimeout(() => status.textContent = "", 3000);
};

// --- DATABASE LOGIKK ---
async function updateDbPathDisplay() {
    try {
        const path = await invokeCommand('get_db_path');
        const el = document.getElementById('current-db-path');
        if (el) el.textContent = path || "Ukjent";
    } catch (e) {
        console.error("Feil ved henting av database-sti:", e);
        const el = document.getElementById('current-db-path');
        if (el) el.textContent = "Feil ved tilkobling til database";
    }
}

window.velgNyDatabase = async function () {
    const status = document.getElementById('db-status');
    status.textContent = "Venter på valg...";
    const path = await invokeCommand('open_db_dialog');
    if (path) {
        status.textContent = "Bytter database...";
        try {
            await invokeCommand('set_db_path', { path: path });
            status.textContent = "Oppdatert! Laster på nytt..."; setTimeout(() => location.reload(), 1000);
        } catch (e) {
            status.textContent = "Feil: " + e;
            status.style.color = "#e74c3c";
            console.error("Database-bytte exception:", e);
        }
    } else { status.textContent = "Avbrutt."; }
};

window.opprettNyDatabase = async function () {
    const status = document.getElementById('db-status');
    status.textContent = "Velg hvor...";
    const path = await invokeCommand('save_db_dialog');
    if (path) {
        status.textContent = "Oppretter...";
        try {
            await invokeCommand('set_db_path', { path: path });
            status.textContent = "Opprettet! Laster på nytt..."; setTimeout(() => location.reload(), 1000);
        } catch (e) {
            status.textContent = "Feil: " + e;
            status.style.color = "#e74c3c";
            console.error("Database-opprettelse exception:", e);
        }
    } else { status.textContent = "Avbrutt."; }
};

window.flyttDatabase = async function () {
    const status = document.getElementById('db-status');
    status.textContent = "Velg destinasjon...";
    const path = await invokeCommand('save_db_dialog');
    if (path) {
        status.textContent = "Flytter...";
        try {
            await invokeCommand('move_db', { path: path });
            status.textContent = "Flyttet! Laster på nytt..."; setTimeout(() => location.reload(), 1000);
        } catch (e) {
            status.textContent = "Feil: " + e;
            status.style.color = "#e74c3c";
            console.error("Database-flytt exception:", e);
        }
    } else { status.textContent = "Avbrutt."; }
};

function fixLogoPath() {
    const aboutLogo = document.querySelector('#modal-om img');
    if (aboutLogo) {
        aboutLogo.src = 'ikon.png';
    }
}

// Quill godtar «khanacademy.org» som relativ lenke (den får appens protokoll). Legg derfor til https://
// (eller mailto: for e-postadresser) før Quill sjekker og lagrer adressen.
const QuillLenke = Quill.import('formats/link');
const quillLenkeSanitize = QuillLenke.sanitize;
QuillLenke.sanitize = function (url) { return quillLenkeSanitize.call(this, normaliserLenkeUrl(url)); };

const toolbarOptions = [['bold', 'italic', 'underline', 'strike'], [{ 'list': 'ordered' }, { 'list': 'bullet' }], [{ 'color': [] }, { 'background': [] }], ['link'], ['clean']];
const quillOptions = { theme: 'snow', modules: { toolbar: toolbarOptions }, spellcheck: false };

// Eksempeladresse i lenkeboksen, og klikk på adressen i lenkeboksen åpner nettleseren (ikke appvinduet).
function klargjorLenkeEditor(quill) {
    const tooltip = quill.theme && quill.theme.tooltip;
    if (!tooltip) return;
    tooltip.textbox.setAttribute('data-link', 'https://eksempel.no');
    // Quill gjør ingenting når lenkeknappen trykkes uten markert tekst – si fra i stedet.
    const toolbar = quill.getModule('toolbar');
    const standardHandler = toolbar.handlers.link;
    toolbar.addHandler('link', function (verdi) {
        const utvalg = quill.getSelection();
        if (verdi && (!utvalg || utvalg.length === 0)) return showToast('Marker teksten du vil gjøre om til lenke');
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

function setupEmojiPicker(quill) {
    const toolbar = quill.getModule('toolbar').container;

    const formatsGroup = document.createElement('span');
    formatsGroup.className = 'ql-formats';
    formatsGroup.style.position = 'relative';

    const btn = document.createElement('button');
    btn.className = 'ql-emoji-btn';
    btn.type = 'button';
    btn.title = 'Sett inn ikon';
    btn.innerHTML = '<i class="far fa-smile" style="font-size: 14px; color:#cbd5e1;"></i>';

    const popover = document.createElement('div');
    popover.className = 'emoji-popover glass-panel';
    popover.style.display = 'none';

    const categories = [
        {
            name: "Skole & Fag",
            emojis: ["📝", "📚", "📖", "✏️", "💻", "🧪", "🔬", "🎨", "🎵", "⚽", "🏀", "🎓"]
        },
        {
            name: "Status & Vurdering",
            emojis: ["✅", "❌", "⚠️", "ℹ️", "❓", "❗", "💡", "⭐", "🔴", "🟢", "🔵", "🟡", "📌", "🚩"]
        },
        {
            name: "Reaksjoner & Symboler",
            emojis: ["👍", "👎", "😊", "😃", "🎉", "🔥", "👏", "🙌", "💯", "🌟", "💬", "📅", "⏰", "⏳"]
        }
    ];

    categories.forEach(cat => {
        const catTitle = document.createElement('div');
        catTitle.className = 'emoji-cat-title';
        catTitle.textContent = cat.name;
        popover.appendChild(catTitle);

        const grid = document.createElement('div');
        grid.className = 'emoji-grid';

        cat.emojis.forEach(emoji => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'emoji-item';
            item.textContent = emoji;
            item.onclick = (e) => {
                e.stopPropagation();
                const sel = quill.getSelection(true);
                const idx = sel ? sel.index : quill.getLength();
                quill.insertText(idx, emoji + " ");
                quill.setSelection(idx + emoji.length + 1);
                popover.style.display = 'none';
                document.querySelectorAll('.editor-grid > div').forEach(d => d.style.zIndex = '1');
            };
            grid.appendChild(item);
        });
        popover.appendChild(grid);
    });

    btn.onclick = (e) => {
        e.stopPropagation();
        document.querySelectorAll('.emoji-popover').forEach(p => {
            if (p !== popover) p.style.display = 'none';
        });
        const isHidden = popover.style.display === 'none';
        popover.style.display = isHidden ? 'block' : 'none';
        document.querySelectorAll('.editor-grid > div').forEach(d => d.style.zIndex = '1');
        const col = btn.closest('.editor-grid > div');
        if (col && isHidden) col.style.zIndex = '9999';
    };

    formatsGroup.appendChild(btn);
    formatsGroup.appendChild(popover);
    toolbar.appendChild(formatsGroup);
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.emoji-popover') && !e.target.closest('.ql-emoji-btn')) {
        document.querySelectorAll('.emoji-popover').forEach(p => p.style.display = 'none');
        document.querySelectorAll('.editor-grid > div').forEach(d => d.style.zIndex = '1');
    }
});
setupEmojiPicker(quillAkt); setupEmojiPicker(quillKrav);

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

const SPRAK_CONFIG = {
    "Bokmål": {
        code: "nb",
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
            topicPlaceholder: "Tema for uken...",
            thisWeek: "Denne uken",
            nextWeek: "Neste uke"
        },
        previewHeaders: {
            weekPrefix: "UKE",
            topic: "TEMA",
            activities: "AKTIVITETER",
            homework: "ARBEIDSKRAV",
            links: "LENKER"
        }
    },
    "Nynorsk": {
        code: "nn",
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
            topicPlaceholder: "Tema for veka...",
            thisWeek: "Denne veka",
            nextWeek: "Neste veke"
        },
        previewHeaders: {
            weekPrefix: "VEKE",
            topic: "TEMA",
            activities: "AKTIVITETAR",
            homework: "ARBEIDSKRAV",
            links: "LENKJER"
        }
    },
    "Engelsk": {
        code: "en",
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
            topicPlaceholder: "Topic of the week...",
            thisWeek: "This week",
            nextWeek: "Next week"
        },
        previewHeaders: {
            weekPrefix: "WEEK",
            topic: "TOPIC",
            activities: "ACTIVITIES",
            homework: "HOMEWORK",
            links: "LINKS"
        }
    },
    "Spansk": {
        code: "es",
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
            topicPlaceholder: "Tema de la semana...",
            thisWeek: "Esta semana",
            nextWeek: "Próxima semana"
        },
        previewHeaders: {
            weekPrefix: "SEMANA",
            topic: "TEMA",
            activities: "ACTIVIDADES",
            homework: "TAREAS",
            links: "ENLACES"
        }
    },
    "Tysk": {
        code: "de",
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
            topicPlaceholder: "Thema der Woche...",
            thisWeek: "Diese Woche",
            nextWeek: "Nächste Woche"
        },
        previewHeaders: {
            weekPrefix: "WOCHE",
            topic: "THEMA",
            activities: "AKTIVITÄTEN",
            homework: "HAUSAUFGABEN",
            links: "LINKS"
        }
    }
};

document.getElementById('menu-archive-toggle').addEventListener('click', function () { this.classList.toggle('menu-open'); document.getElementById('archive-submenu').classList.toggle('open'); });
document.getElementById('menu-export-toggle').addEventListener('click', function () { this.classList.toggle('menu-open'); document.getElementById('export-submenu').classList.toggle('open'); });
document.getElementById('menu-settings-toggle').addEventListener('click', function () { this.classList.toggle('menu-open'); document.getElementById('settings-submenu').classList.toggle('open'); });

window.switchView = async function (viewName) {
    if (viewName !== 'editor' && (autoSaveTimer || isEditorDirty)) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        if (activeEditorFag) await utførLagring(false);
    }
    document.querySelectorAll('.menu-item, .submenu-item').forEach(el => el.classList.remove('active'));

    if (viewName === 'editor') { document.getElementById('menu-editor').classList.add('active'); if (currentFagData.length > 0) loadPlan(); }
    if (viewName === 'preview') {
        document.getElementById('menu-preview').classList.add('active');
        await loadPreviewDropdown();
    }
    if (viewName === 'fag') { document.getElementById('menu-fag').classList.add('active'); loadSettings(); }

    if (viewName === 'search') { document.getElementById('menu-search').classList.add('active'); document.getElementById('menu-archive-toggle').classList.add('active'); loadSearchDropdown(); }
    if (viewName === 'timeline') { document.getElementById('menu-timeline').classList.add('active'); document.getElementById('menu-archive-toggle').classList.add('active'); loadTimelineDropdown(); }
    if (viewName === 'export-fag') { document.getElementById('menu-export-fag').classList.add('active'); document.getElementById('menu-export-toggle').classList.add('active'); loadExportDropdown(); document.getElementById('export-status').innerText = ""; document.getElementById('import-status').innerText = ""; }
    if (viewName === 'export-pdf') { document.getElementById('menu-export-pdf').classList.add('active'); document.getElementById('menu-export-toggle').classList.add('active'); loadPdfDropdown(); }

    if (viewName === 'settings-skoleaar') { document.getElementById('menu-settings-skoleaar').classList.add('active'); document.getElementById('menu-settings-toggle').classList.add('active'); }
    if (viewName === 'settings-db') { document.getElementById('menu-settings-db').classList.add('active'); document.getElementById('menu-settings-toggle').classList.add('active'); }
    if (viewName === 'about') { document.getElementById('menu-about').classList.add('active'); document.getElementById('menu-settings-toggle').classList.add('active'); document.getElementById('settings-submenu').classList.add('open'); }
    if (viewName === 'changelog') { document.getElementById('menu-changelog').classList.add('active'); document.getElementById('menu-settings-toggle').classList.add('active'); document.getElementById('settings-submenu').classList.add('open'); renderChangelog(); }

    document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active'));
    document.getElementById(`view-${viewName}`).classList.add('active');
};
document.querySelector('.menu-item').classList.add('active');

const closeBtns = document.querySelectorAll(".close-modal");
closeBtns.forEach(btn => btn.onclick = () => {
    document.getElementById("modal-sist-uke").style.display = "none";
    document.getElementById("modal-import").style.display = "none";
    document.getElementById("modal-fag").style.display = "none";
    const mNull = document.getElementById("modal-nullstill");
    if (mNull) mNull.style.display = "none";
    const mPdf = document.getElementById("modal-pdf-export");
    if (mPdf) mPdf.style.display = "none";
    const mWhatsNew = document.getElementById("modal-whats-new");
    if (mWhatsNew) mWhatsNew.style.display = "none";
    const mKoll = document.getElementById("modal-periode-kollisjon");
    if (mKoll) mKoll.style.display = "none";
    const mUker = document.getElementById("modal-periode-uker");
    if (mUker) mUker.style.display = "none";
    const mFrakobling = document.getElementById("modal-periode-frakobling");
    if (mFrakobling) mFrakobling.style.display = "none";
});
window.onclick = (e) => { if (e.target.classList.contains('modal')) e.target.style.display = "none"; };

function visModalMedPlan(data) {
    const container = document.getElementById('prev-week-content');
    document.getElementById("modal-sist-uke").style.display = "block";
    const fagName = (data && data.fag) || document.getElementById('fag-select')?.value || document.getElementById('tidslinje-fag')?.value;
    const fagObj = currentFagData.find(f => f.navn === fagName);
    const sprak = fagObj ? fagObj.sprak || "Bokmål" : "Bokmål";
    const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG["Bokmål"];

    if (data && (data.tema || data.aktivitet || data.arbeidskrav)) {
        document.getElementById('prev-week-num').textContent = data.uke || data.visningsUke;
        container.innerHTML = `<div class="prev-week-grid"><div class="prev-col"><div class="prev-header" style="color:#faa61a;border-color:#faa61a;">${cfg.previewHeaders.topic}</div><div class="prev-content">${data.tema || '-'}</div></div><div class="prev-col"><div class="prev-header" style="color:#3ba55c;border-color:#3ba55c;">${cfg.previewHeaders.activities}</div><div class="prev-content">${data.aktivitet || '-'}</div></div><div class="prev-col"><div class="prev-header" style="color:#e67e22;border-color:#e67e22;">${cfg.previewHeaders.homework}</div><div class="prev-content">${data.arbeidskrav || '-'}</div></div></div>`;
    } else {
        document.getElementById('prev-week-num').textContent = data?.visningsUke || "Ingen data";
        container.innerHTML = "<p style='color: white; padding: 20px;'>Fant ingen plan fra forrige undervisningsuke.</p>";
    }
}

document.getElementById('sist-uke-btn').addEventListener('click', async () => {
    try {
        const uke = document.getElementById('uke-input').value; const aar = document.getElementById('aar-input').value; const fag = document.getElementById('fag-select').value;
        const data = await invokeCommand('hent_forrige_plan', { uke: Number(uke), ar: Number(aar), fag: fag });
        visModalMedPlan(data);
    } catch (e) { }
});

function updateEditorLanguageUI(cfg) {
    const headerUke = document.getElementById('header-col-uke');
    const headerTema = document.getElementById('header-col-tema');
    const headerAkt = document.getElementById('header-col-akt');
    const headerKrav = document.getElementById('header-col-krav');
    const temaInput = document.getElementById('tema-input');

    if (headerUke) headerUke.textContent = cfg.editorHeaders.week;
    if (headerTema) headerTema.textContent = cfg.editorHeaders.topic;
    if (headerAkt) headerAkt.textContent = cfg.editorHeaders.activities;
    if (headerKrav) headerKrav.textContent = cfg.editorHeaders.homework;
    if (temaInput) temaInput.placeholder = cfg.editorHeaders.topicPlaceholder;

    const wk = parseInt(document.getElementById('uke-input')?.value);
    const realNextWeek = getRealWeek() + 1;
    const realNextWeekFixed = realNextWeek > 53 ? 1 : realNextWeek;
    const ukeLabel = document.getElementById('uke-label');
    if (ukeLabel) {
        if (wk === realNextWeekFixed) ukeLabel.textContent = cfg.editorHeaders.nextWeek;
        else if (wk === getRealWeek()) ukeLabel.textContent = cfg.editorHeaders.thisWeek;
        else ukeLabel.textContent = "";
    }
}

async function navigateWeek(delta) {
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        if (activeEditorFag) await utførLagring(false);
    }
    let currentWeek = parseInt(document.getElementById('uke-input').value) || getRealWeek();
    let currentYear = parseInt(document.getElementById('aar-input').value) || new Date().getFullYear();
    
    let newWeek = currentWeek + delta;
    let newYear = currentYear;

    if (newWeek < 1) {
        newWeek = 52;
        newYear -= 1;
    } else if (newWeek > 52) {
        newWeek = 1;
        newYear += 1;
    }

    document.getElementById('aar-input').value = newYear;
    document.getElementById('uke-input').value = newWeek;
    document.getElementById('uke-display').textContent = newWeek;

    loadPlan();
}

async function updateWeekDisplay(newWeek) {
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        if (activeEditorFag) await utførLagring(false);
    }
    if (newWeek < 1) newWeek = 52; 
    if (newWeek > 53) newWeek = 1;
    document.getElementById('uke-input').value = newWeek; 
    document.getElementById('uke-display').textContent = newWeek;

    loadPlan();
}

function getRealWeek() {
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    return Math.ceil((((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / 86400000) + 1) / 7);
}
document.getElementById('prev-week-nav').addEventListener('click', () => navigateWeek(-1));
document.getElementById('next-week-nav').addEventListener('click', () => navigateWeek(1));

async function loadSubjects() {
    try {
        currentFagData = await invokeCommand('hent_fag');

        const filteredFag = currentFagData.filter(f => f.skoleaar === currentSchoolYear);

        // Ved oppstart er lista tom: start på faget som sist var i bruk.
        const select = document.getElementById('fag-select'); const currentSelection = select.value || innstillinger['sist_fag'] || '';
        select.innerHTML = '';
        filteredFag.forEach(fag => { const opt = document.createElement('option'); opt.value = fag.navn; opt.textContent = fag.navn; select.appendChild(opt); });

        if (currentSelection && filteredFag.some(f => f.navn === currentSelection)) select.value = currentSelection;
        else if (filteredFag.length > 0) select.value = filteredFag[0].navn;
        else select.value = "";

        loadPlan();
        if (document.getElementById('export-fag-select')) loadExportDropdown();
        if (document.getElementById('pdf-fag-select')) loadPdfDropdown();
    } catch (e) { throw e; }
}

async function loadPlan() {
    isLoadingData = true;
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    const fagNavn = document.getElementById('fag-select').value;
    
    const fag = currentFagData.find(f => f.navn === fagNavn);
    const sprak = fag ? fag.sprak || "Bokmål" : "Bokmål";
    const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG["Bokmål"];

    updateEditorLanguageUI(cfg);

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
        document.getElementById('tema-input').value = data ? data.tema : '';

        if (data && data.aktivitet) quillAkt.root.innerHTML = data.aktivitet;
        else { 
            quillAkt.setContents([]); 
            if (fag && fag.dager) {
                fag.dager.forEach(d => {
                    const translatedDay = cfg.days[d] || d;
                    quillAkt.insertText(quillAkt.getLength() - 1, translatedDay + ":", 'bold', true);
                    quillAkt.insertText(quillAkt.getLength() - 1, "\n\n");
                });
            }
        }

        if (data && data.arbeidskrav) quillKrav.root.innerHTML = data.arbeidskrav;
        else {
            quillKrav.setContents([]);
            if (fag && fag.leksedager) {
                const currentWeek = parseInt(document.getElementById('uke-input').value) || getRealWeek();
                const nextWeek = currentWeek >= 52 ? 1 : currentWeek + 1;

                const dayOrder = {
                    "Mandag": 1,
                    "Tirsdag": 2,
                    "Onsdag": 3,
                    "Torsdag": 4,
                    "Fredag": 5,
                    "Mandag (neste uke)": 6
                };

                const sortedDays = [...fag.leksedager].sort((a, b) => (dayOrder[a] || 99) - (dayOrder[b] || 99));

                sortedDays.forEach(d => {
                    let labelFunc = cfg.homeworkLabels[d];
                    let label = "";
                    if (typeof labelFunc === 'function') {
                        label = labelFunc(nextWeek);
                    } else if (typeof labelFunc === 'string') {
                        label = labelFunc;
                    } else {
                        label = "Til " + d.toLowerCase() + ":";
                    }
                    quillKrav.insertText(quillKrav.getLength() - 1, label, 'bold', true);
                    quillKrav.insertText(quillKrav.getLength() - 1, "\n\n");
                });
            }
        }
        oppdaterPeriodeBanner(null);
        try {
            const periode = await invokeCommand('hent_periode_for_uke', { fag: fagNavn, ar: Number(aar), uke: Number(uke) });
            oppdaterPeriodeBanner(periode);
        } catch (e) { /* banner er ikke kritisk */ }
    } catch (e) {
        console.error(e);
    } finally {
        setTimeout(() => {
            isLoadingData = false;
            isEditorDirty = false;
        }, 100);
    }
}

async function utførLagring(erAutolagring = false) {
    if (stabelState) return lagreStabelRader(erAutolagring);
    const targetFag = activeEditorFag || document.getElementById('fag-select')?.value;
    const targetUke = activeEditorUke || document.getElementById('uke-input')?.value;
    const targetAar = activeEditorAar || document.getElementById('aar-input')?.value;
    if (!targetFag) return;

    const btn = document.getElementById('lagre-btn');
    if (!erAutolagring) {
        if (btn) { btn.textContent = "Lagrer..."; btn.disabled = true; }
    }

    try {
        const payload = {
            uke: Number(targetUke),
            ar: Number(targetAar),
            fag: targetFag,
            tema: document.getElementById('tema-input').value,
            aktivitet: quillAkt.root.innerHTML,
            arbeidskrav: quillKrav.root.innerHTML
        };
        await invokeCommand('lagre_plan', payload);
        // Levende kobling: hvis uka er del av en periodeplan, oppdater de andre ukene.
        try {
            await invokeCommand('propager_til_periode', {
                fag: payload.fag,
                ar: payload.ar,
                uke: payload.uke,
                tema: payload.tema,
                aktivitet: payload.aktivitet,
                arbeidskrav: payload.arbeidskrav
            });
        } catch (e) { console.error('Kunne ikke propagere til periodeplan:', e); }
        isEditorDirty = false;
        if (!erAutolagring) {
            showToast('Ukeplan lagret');
        }
        if (autoSaveTimer) {
            clearTimeout(autoSaveTimer);
            autoSaveTimer = null;
        }
    } catch (e) {
        showToast('Feil ved lagring', true);
    } finally {
        if (!erAutolagring && btn) {
            btn.innerHTML = '<i class="fas fa-save"></i> Lagre';
            btn.disabled = false;
        }
    }
}
document.getElementById('lagre-btn').addEventListener('click', () => utførLagring(false));

window.openNullstillModal = function() {
    const fagNavn = document.getElementById('fag-select').value;
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    if (!fagNavn) return;

    const undertittel = document.getElementById('nullstill-modal-undertittel');
    if (undertittel) {
        undertittel.textContent = `Dette vil fjerne alt innhold du har skrevet for "${fagNavn}" i uke ${uke} (${aar}) og tilbakestille til standard mal.`;
    }
    const modal = document.getElementById('modal-nullstill');
    if (modal) modal.style.display = 'block';
};

window.bekreftNullstillUke = async function() {
    const modal = document.getElementById('modal-nullstill');
    if (modal) modal.style.display = 'none';

    const fagNavn = document.getElementById('fag-select').value;
    const uke = document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    if (!fagNavn) return;

    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    isLoadingData = true;

    const fag = currentFagData.find(f => f.navn === fagNavn);
    const sprak = fag ? fag.sprak || "Bokmål" : "Bokmål";
    const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG["Bokmål"];

    document.getElementById('tema-input').value = "";
    quillAkt.setContents([]);
    if (fag && fag.dager) {
        fag.dager.forEach(d => {
            const translatedDay = cfg.days[d] || d;
            quillAkt.insertText(quillAkt.getLength() - 1, translatedDay + ":", 'bold', true);
            quillAkt.insertText(quillAkt.getLength() - 1, "\n\n");
        });
    }

    quillKrav.setContents([]);
    if (fag && fag.leksedager) {
        const currentWeek = parseInt(uke) || getRealWeek();
        const nextWeek = currentWeek >= 52 ? 1 : currentWeek + 1;

        const dayOrder = {
            "Mandag": 1,
            "Tirsdag": 2,
            "Onsdag": 3,
            "Torsdag": 4,
            "Fredag": 5,
            "Mandag (neste uke)": 6
        };

        const sortedDays = [...fag.leksedager].sort((a, b) => (dayOrder[a] || 99) - (dayOrder[b] || 99));

        sortedDays.forEach(d => {
            let labelFunc = cfg.homeworkLabels[d];
            let label = "";
            if (typeof labelFunc === 'function') {
                label = labelFunc(nextWeek);
            } else if (typeof labelFunc === 'string') {
                label = labelFunc;
            } else {
                label = "Til " + d.toLowerCase() + ":";
            }
            quillKrav.insertText(quillKrav.getLength() - 1, label, 'bold', true);
            quillKrav.insertText(quillKrav.getLength() - 1, "\n\n");
        });
    }

    isLoadingData = false;
    activeEditorFag = fagNavn;
    activeEditorUke = uke;
    activeEditorAar = aar;
    isEditorDirty = false;

    // Lagre den nullstilte planen umiddelbart i databasen
    try {
        const payload = {
            uke: Number(uke),
            ar: Number(aar),
            fag: fagNavn,
            tema: "",
            aktivitet: quillAkt.root.innerHTML,
            arbeidskrav: quillKrav.root.innerHTML
        };
        await invokeCommand('lagre_plan', payload);
    } catch (e) {
        console.error("Feil ved nullstilling:", e);
    }
};

document.getElementById('nullstill-uke-btn')?.addEventListener('click', window.openNullstillModal);
document.getElementById('nullstill-avbryt-btn')?.addEventListener('click', () => {
    const modal = document.getElementById('modal-nullstill');
    if (modal) modal.style.display = 'none';
});
document.getElementById('nullstill-bekreft-btn')?.addEventListener('click', window.bekreftNullstillUke);

function triggerAutoSave() {
    if (isLoadingData) return;
    isEditorDirty = true;
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
        utførLagring(true);
    }, 1500);
}
document.getElementById('tema-input').addEventListener('input', triggerAutoSave);
quillAkt.on('text-change', (delta, oldDelta, source) => { if (source === 'user') triggerAutoSave(); });
quillKrav.on('text-change', (delta, oldDelta, source) => { if (source === 'user') triggerAutoSave(); });

document.getElementById('fag-select').addEventListener('change', async () => {
    settInnstilling('sist_fag', document.getElementById('fag-select').value);
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        if (activeEditorFag) {
            await utførLagring(false);
        }
    }
    loadPlan();
});

document.getElementById('share-btn').addEventListener('click', () => {
    try {
        const payload = { tema: document.getElementById('tema-input').value, aktivitet: quillAkt.root.innerHTML, arbeidskrav: quillKrav.root.innerHTML };
        const code = "UPLAN::" + utf8ToBase64(JSON.stringify(payload));
        navigator.clipboard.writeText(code).then(() => { showToast('Delingskode kopiert'); }).catch(() => { showToast('Kunne ikke kopiere', true); });
    } catch (e) {
        showToast('Feil ved deling', true);
    }
});
document.getElementById('import-modal-btn').addEventListener('click', () => { document.getElementById('import-textarea').value = ""; document.getElementById('modal-import').style.display = "block"; });
document.getElementById('confirm-import-btn').addEventListener('click', () => {
    try {
        const raw = document.getElementById('import-textarea').value.trim().replace("UPLAN::", ""); 
        const data = JSON.parse(base64ToUtf8(raw));
        isLoadingData = true; document.getElementById('tema-input').value = data.tema || ""; quillAkt.root.innerHTML = data.aktivitet || ""; quillKrav.root.innerHTML = data.arbeidskrav || ""; isLoadingData = false; utførLagring(true);
        document.getElementById('modal-import').style.display = "none"; showToast('Ukeplan importert');
    } catch (e) { document.getElementById('import-error-msg').textContent = "Ugyldig kode."; }
});

async function loadExportDropdown() {
    const select = document.getElementById('export-fag-select'); select.innerHTML = '';
    currentFagData.forEach(fag => { const opt = document.createElement('option'); opt.value = fag.navn; opt.textContent = `${fag.navn} (${fag.skoleaar})`; select.appendChild(opt); });
    const activeFag = document.getElementById('fag-select').value; if (activeFag) select.value = activeFag;
}
document.getElementById('do-export-fag-btn').addEventListener('click', async () => {
    const fag = document.getElementById('export-fag-select').value; const status = document.getElementById('export-status'); if (!fag) return;
    try { const data = await invokeCommand('eksporter_fag', { navn: fag }); status.textContent = `Lagret: ${data.filename} ✅`; status.style.color = "#43b581"; } catch (e) { status.textContent = "Eksport feilet: " + e; status.style.color = "#e74c3c"; }
});
document.getElementById('open-export-folder-btn').addEventListener('click', async () => { await invokeCommand('open_export_folder'); });
document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files[0]; const status = document.getElementById('import-status'); if (!file) return;
    status.textContent = "Leser fil..."; status.style.color = "#ccc";
    const reader = new FileReader();
    reader.onload = async (evt) => {
        try {
            const jsonData = JSON.parse(evt.target.result);
            if (!jsonData.meta.skoleaar) jsonData.meta.skoleaar = currentSchoolYear;
            status.textContent = "Importerer..."; const result = await invokeCommand('importer_fag', { meta: jsonData.meta, planer: jsonData.planer }); status.textContent = `Suksess! Fag: ${result.nyttNavn} (${result.antallPlaner} planer)`; status.style.color = "#43b581"; await loadSubjects();
        } catch (err) { status.textContent = "Feil: " + (err.message || err); status.style.color = "#e74c3c"; }
        e.target.value = '';
    };
    reader.readAsText(file);
});

async function loadPdfDropdown() {
    const select = document.getElementById('pdf-fag-select'); select.innerHTML = '';
    currentFagData.forEach(fag => { const opt = document.createElement('option'); opt.value = fag.navn; opt.textContent = `${fag.navn} (${fag.skoleaar})`; select.appendChild(opt); });
    // Start på faget som er åpent i Planlegger, med periodeplanens uker hvis den har egne bokser.
    const aktivtFag = document.getElementById('fag-select')?.value;
    if (aktivtFag && currentFagData.some(f => f.navn === aktivtFag)) select.value = aktivtFag;
    document.getElementById('pdf-aar').value = new Date().getFullYear();
    oppdaterPdfUker();
}

function oppdaterPdfUker() {
    const fag = document.getElementById('pdf-fag-select').value;
    const aar = document.getElementById('pdf-aar').value;
    const lagret = fag ? hentLagretStabel(fag, aar) : null;
    const uke = parseInt(document.getElementById('uke-input').value);
    document.getElementById('pdf-start').value = lagret ? lagret.fra : uke;
    document.getElementById('pdf-slutt').value = lagret ? lagret.til : uke + 4;
}
document.getElementById('pdf-fag-select')?.addEventListener('change', oppdaterPdfUker);

window.genererPDF = async function () {
    const fag = document.getElementById('pdf-fag-select').value;
    const aar = document.getElementById('pdf-aar').value;
    const start = document.getElementById('pdf-start').value;
    const slutt = document.getElementById('pdf-slutt').value;
    const printArea = document.getElementById('print-area');
    if (!fag) return alert("Velg et fag");

    try {
        // Stigende rekkefølge, og uker med delt innhold (periodeplan) skrives ut som én boks med intervallet.
        const bokser = await hentStabelBokser(fag, Number(aar), Number(start), Number(slutt));
        printArea.innerHTML = "";
        const tittel = document.createElement('h1'); tittel.textContent = `${fag} (${aar})`; tittel.style.textAlign = 'center'; tittel.style.marginBottom = '30px'; printArea.appendChild(tittel);
        if (bokser.length === 0) { printArea.innerHTML += "<p style='text-align:center'>Ingen planer funnet.</p>"; }
        else {
            bokser.forEach((p, i) => {
                const wrapper = document.createElement('div');
                wrapper.style.breakInside = 'avoid';
                wrapper.style.pageBreakInside = 'avoid';
                wrapper.style.marginBottom = '14px';
                // Fagnavnet står i tittelen og på første kort, ikke gjentatt på hver uke.
                wrapper.innerHTML = buildCardHtml(p, false, null, { visFag: i === 0, lenkeNr: false });
                printArea.appendChild(wrapper);
            });
        }
        setTimeout(() => { window.print(); }, 500);
    } catch (e) { alert("Feil ved generering av PDF"); }
};

function createDaySelector(c, s, k, isHomework = false, currentSprak = "Bokmål") {
    const el = document.getElementById(c);
    if (!el) return;
    el.innerHTML = '';
    const cfg = SPRAK_CONFIG[currentSprak] || SPRAK_CONFIG["Bokmål"];
    const days = isHomework ? lekseDagerListe : undervisningsDagerListe;
    days.forEach(d => {
        const x = document.createElement('div');
        x.className = `day-toggle ${s.includes(d) ? k : ''}`;
        x.dataset.canonical = d;
        x.textContent = cfg.days[d] || d;
        x.onclick = () => x.classList.toggle(k);
        el.appendChild(x);
    });
}
function getSelectedDays(c, k) { 
    const el = document.getElementById(c); 
    if (!el) return [];
    const s = []; 
    el.querySelectorAll(`.${k}`).forEach(x => s.push(x.dataset.canonical || x.textContent)); 
    return s;
}

document.getElementById('setting-fag-sprak')?.addEventListener('change', (e) => {
    const sprak = e.target.value;
    const selectedUndervisning = getSelectedDays('undervisning-selector', 'selected');
    const selectedHomework = getSelectedDays('lekse-selector', 'selected-homework');
    createDaySelector('undervisning-selector', selectedUndervisning, 'selected', false, sprak);
    createDaySelector('lekse-selector', selectedHomework, 'selected-homework', true, sprak);
});

window.openAddFagModal = function () {
    document.getElementById('modal-fag-title').innerHTML = '<i class="fas fa-plus-circle" style="color:#6366f1; margin-right:8px;"></i>Legg til nytt fag';
    document.getElementById('setting-fag-navn').value = '';
    const sprakSel = document.getElementById('setting-fag-sprak');
    if (sprakSel) sprakSel.value = 'Bokmål';
    createDaySelector('undervisning-selector', [], 'selected', false, 'Bokmål');
    createDaySelector('lekse-selector', [], 'selected-homework', true, 'Bokmål');
    document.getElementById('save-subject-btn').innerHTML = '<i class="fas fa-save"></i> Lagre fag';
    document.getElementById('slett-fag-btn').style.display = 'none';
    document.getElementById('rename-fag-btn').style.display = 'none';
    document.getElementById('settings-status').textContent = '';
    document.getElementById('modal-fag').style.display = 'block';
};

async function loadSettings() {
    await loadSubjects();
    const container = document.getElementById('fag-cards-container');
    if (!container) return;
    container.innerHTML = '';
    const filtered = currentFagData.filter(f => f.skoleaar === currentSchoolYear);

    if (filtered.length === 0) {
        container.innerHTML = `
            <div style="grid-column: 1 / -1; background: rgba(30, 41, 59, 0.5); padding: 40px; text-align: center; border-radius: 12px; border: 1px dashed rgba(255,255,255,0.15);" class="glass-panel">
                <i class="fas fa-book-open" style="font-size: 36px; color: #64748b; margin-bottom: 15px; display: block;"></i>
                <h3 style="color: white; margin-bottom: 8px;">Ingen fag registrert ennå</h3>
                <p style="color: #94a3b8; font-size: 13px; margin-bottom: 20px;">Klikk på knappen under for å opprette ditt første fag.</p>
                <button class="btn btn-primary" onclick="openAddFagModal()"><i class="fas fa-plus-circle"></i> Legg til fag</button>
            </div>
        `;
        return;
    }

    filtered.forEach(f => {
        const card = document.createElement('div');
        card.className = 'fag-card';

        const sprak = f.sprak || 'Bokmål';
        const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG['Bokmål'];

        const undervisningBadges = f.dager && f.dager.length > 0
            ? f.dager.map(d => `<span class="fag-badge">${cfg.days[d] || d}</span>`).join('')
            : '<span style="font-size:12px; color:#64748b; font-style:italic;">Ingen satt</span>';

        const arbeidskravBadges = f.leksedager && f.leksedager.length > 0
            ? f.leksedager.map(d => `<span class="fag-badge fag-badge-homework">${cfg.days[d] || d}</span>`).join('')
            : '<span style="font-size:12px; color:#64748b; font-style:italic;">Ingen satt</span>';

        card.innerHTML = `
            <div class="fag-card-header">
                <div class="fag-card-title-row">
                    <i class="fas fa-book fag-card-icon"></i>
                    <div class="fag-card-title">${f.navn}</div>
                </div>
                <div class="fag-card-actions-row">
                    <span class="fag-badge-lang"><i class="fas fa-globe"></i> ${sprak}</span>
                    <button class="btn btn-small btn-primary" onclick="editSubject('${f.navn}')">
                        <i class="fas fa-edit"></i> Rediger
                    </button>
                </div>
            </div>
            
            <div class="fag-card-section">
                <div class="fag-card-label">Undervisningsdager</div>
                <div class="fag-badge-list">${undervisningBadges}</div>
            </div>
            
            <div class="fag-card-section" style="margin-top:12px;">
                <div class="fag-card-label" style="color:#f59e0b;">Arbeidskrav-dager</div>
                <div class="fag-badge-list">${arbeidskravBadges}</div>
            </div>
        `;
        container.appendChild(card);
    });
}

window.editSubject = function (n) {
    const f = currentFagData.find(x => x.navn === n);
    if (!f) return;
    const sprak = f.sprak || 'Bokmål';
    document.getElementById('modal-fag-title').innerHTML = `<i class="fas fa-edit" style="color:#6366f1; margin-right:8px;"></i>Rediger ${f.navn}`;
    document.getElementById('setting-fag-navn').value = f.navn;
    const sprakSel = document.getElementById('setting-fag-sprak');
    if (sprakSel) sprakSel.value = sprak;
    createDaySelector('undervisning-selector', f.dager || [], 'selected', false, sprak);
    createDaySelector('lekse-selector', f.leksedager || [], 'selected-homework', true, sprak);
    document.getElementById('slett-fag-btn').style.display = 'inline-block';
    document.getElementById('slett-fag-btn').onclick = () => deleteSubject(n);
    document.getElementById('rename-fag-btn').style.display = 'inline-block';
    document.getElementById('rename-fag-btn').onclick = () => renameSubject(n);
    document.getElementById('save-subject-btn').innerHTML = '<i class="fas fa-save"></i> Oppdater fag';
    document.getElementById('settings-status').textContent = '';
    document.getElementById('modal-fag').style.display = 'block';
};

document.getElementById('cancel-edit-btn').addEventListener('click', () => {
    document.getElementById('modal-fag').style.display = 'none';
});

document.getElementById('save-subject-btn').addEventListener('click', async () => {
    const n = document.getElementById('setting-fag-navn').value.trim();
    if (!n) return alert("Vennligst oppgi fagnavn.");
    const sprak = document.getElementById('setting-fag-sprak')?.value || 'Bokmål';
    const d = getSelectedDays('undervisning-selector', 'selected');
    const l = getSelectedDays('lekse-selector', 'selected-homework');
    try {
        await invokeCommand('lagre_nytt_fag', { navn: n, dager: d, leksedager: l, skoleaar: currentSchoolYear, sprak: sprak });
        await loadSettings();
        document.getElementById('modal-fag').style.display = 'none';
    } catch (e) {
        alert("Feil ved lagring av fag.");
    }
});

window.deleteSubject = async function (n) {
    if (confirm(`Er du sikker på at du vil slette faget "${n}"? Ukeplaner i historikken beholdes, men faget fjernes fra listen.`)) {
        try {
            await invokeCommand('slett_fag', { navn: n });
            await loadSettings();
            document.getElementById('modal-fag').style.display = 'none';
        } catch (e) { }
    }
};

window.renameSubject = async function (oldName) {
    const newName = prompt("Skriv inn nytt navn på faget:", oldName);
    if (newName && newName !== oldName) {
        try {
            await invokeCommand('endre_navn_fag', { gammeltNavn: oldName, nyttNavn: newName });
            await loadSettings();
            document.getElementById('modal-fag').style.display = 'none';
        } catch (e) {
            alert(e || "Feil ved endring av navn.");
        }
    }
};

async function loadPreviewDropdown() {
    const s = document.getElementById('preview-fag-select');
    s.innerHTML = '';
    const filtered = currentFagData.filter(f => f.skoleaar === currentSchoolYear);
    filtered.forEach(f => {
        const o = document.createElement('option');
        o.value = f.navn;
        o.textContent = f.navn;
        s.appendChild(o);
    });

    const activeFag = document.getElementById('fag-select')?.value;
    if (activeFag && filtered.some(f => f.navn === activeFag)) {
        s.value = activeFag;
    } else if (filtered.length > 0) {
        s.value = filtered[0].navn;
    }

    // Sync uke fra planlegger-editoren
    const editorUke = parseInt(document.getElementById('uke-input')?.value);
    if (editorUke) {
        document.getElementById('preview-uke-input').value = editorUke;
    } else {
        const nextWeek = getRealWeek() + 1;
        const nextWeekFixed = nextWeek > 53 ? 1 : nextWeek;
        document.getElementById('preview-uke-input').value = nextWeekFixed;
    }

    const toggleAllFag = document.getElementById('toggle-all-fag');
    const toggleHideHeader = document.getElementById('toggle-hide-header');
    if (toggleAllFag) {
        toggleAllFag.checked = localStorage.getItem('ukeplan_previewVisAlleFag') === 'true';
        if (s) s.disabled = toggleAllFag.checked;
    }
    if (toggleHideHeader) {
        toggleHideHeader.checked = localStorage.getItem('ukeplan_previewSkjulHeader') === 'true';
    }
    const toggleHelePerioden = document.getElementById('toggle-hele-perioden');
    if (toggleHelePerioden) {
        // På som standard: bare en eksplisitt «false» skrur av.
        toggleHelePerioden.checked = localStorage.getItem('ukeplan_previewHelePerioden') !== 'false';
    }

    await renderPreview('preview-container');
}

document.getElementById('toggle-all-fag')?.addEventListener('change', (e) => {
    const sel = document.getElementById('preview-fag-select');
    if (sel) sel.disabled = e.target.checked;
    localStorage.setItem('ukeplan_previewVisAlleFag', e.target.checked);
    renderPreview('preview-container');
});

document.getElementById('toggle-hele-perioden')?.addEventListener('change', (e) => {
    localStorage.setItem('ukeplan_previewHelePerioden', e.target.checked);
    renderPreview('preview-container');
});

document.getElementById('toggle-hide-header')?.addEventListener('change', (e) => {
    localStorage.setItem('ukeplan_previewSkjulHeader', e.target.checked);
    renderPreview('preview-container');
});

// Pilene ved siden av ukefeltet i Visning: én uke frem/tilbake (holder seg innenfor 1–53).
function byttVisningUke(delta) {
    const input = document.getElementById('preview-uke-input');
    if (!input) return;
    const uke = Math.min(53, Math.max(1, (parseInt(input.value) || getRealWeek()) + delta));
    input.value = uke;
    renderPreview('preview-container');
}
document.getElementById('preview-uke-forrige')?.addEventListener('click', () => byttVisningUke(-1));
document.getElementById('preview-uke-neste')?.addEventListener('click', () => byttVisningUke(1));

document.getElementById('preview-uke-input')?.addEventListener('input', () => {
    renderPreview('preview-container');
});

document.getElementById('preview-uke-input')?.addEventListener('change', () => {
    renderPreview('preview-container');
});

document.getElementById('preview-fag-select')?.addEventListener('change', () => {
    renderPreview('preview-container');
});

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

function sprakConfigForFag(fagnavn) {
    const fagObj = currentFagData.find(f => f.navn === fagnavn);
    return SPRAK_CONFIG[fagObj ? fagObj.sprak || "Bokmål" : "Bokmål"] || SPRAK_CONFIG["Bokmål"];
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
function buildCardHtml(d, hideHeader = false, cardId = null, opts = {}) {
    const fagObj = currentFagData.find(f => f.navn === d.fag);
    const sprak = fagObj ? fagObj.sprak || "Bokmål" : "Bokmål";
    const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG["Bokmål"];
    const lenkeReg = opts.lenkeReg || opprettLenkeRegister();
    const visLenkeNr = opts.lenkeNr !== false;
    const aktivitetHtml = merkLenker(d.aktivitet, lenkeReg, visLenkeNr);
    const arbeidskravHtml = merkLenker(d.arbeidskrav, lenkeReg, visLenkeNr);

    const ukeTekst = (d._periode && d._periode.startUke !== d._periode.sluttUke)
        ? `${d._periode.startUke}–${d._periode.sluttUke}`
        : `${d.uke}`;
    const fagTekst = opts.visFag === false ? '' : d.fag;
    const skygge = opts.utenSkygge ? 'none' : '0 10px 15px -3px rgba(0, 0, 0, 0.1)';
    const headerHtml = hideHeader ? '' : `<div class="preview-header"><span>${fagTekst}</span><span>${cfg.previewHeaders.weekPrefix} ${ukeTekst}</span></div>`;
    const idAttr = cardId ? `id="${cardId}"` : '';
    return `<div ${idAttr} class="preview-card" data-uke="${ukeTekst}" style="margin-bottom: 0; background:#ffffff; box-shadow: ${skygge}; border-radius:0; overflow:hidden;">${headerHtml}<div class="preview-grid"><div class="preview-section" style="border-left: 5px solid #faa61a;"><span class="preview-h" style="color: #faa61a;">${cfg.previewHeaders.topic}</span><div style="white-space: pre-wrap;">${d.tema || '-'}</div></div><div class="preview-section" style="border-left: 5px solid #3ba55c;"><span class="preview-h" style="color: #3ba55c;">${cfg.previewHeaders.activities}</span><div style="white-space: pre-wrap;">${aktivitetHtml || '-'}</div></div><div class="preview-section" style="border-left: 5px solid #e67e22;"><span class="preview-h" style="color: #e67e22;">${cfg.previewHeaders.homework}</span><div style="white-space: pre-wrap;">${arbeidskravHtml || '-'}</div></div></div></div>`;
}

// «Hele perioden»-bryteren i Visning (på som standard).
function visHelePerioden() {
    return document.getElementById('toggle-hele-perioden')?.checked !== false;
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
    const sett = new Set();
    const bokser = [];
    for (const p of planer) {
        if (!(p.tema || p.aktivitet || p.arbeidskrav)) continue;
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
    return bokser.map((b, i) => buildCardHtml(b, false, null, { visFag: i === 0 && !hideHeader, lenkeReg })).join('');
}

// Flere uker under hverandre i én beholder, slik at «Kopier bilde» gir ett samlet bilde.
async function renderPreviewStabel(el, fag, intervall) {
    const aar = Number(document.getElementById('aar-input').value);
    el.innerHTML = '<p style="padding:20px; color: white;">Laster uker...</p>';
    let bokser = [];
    try {
        bokser = await hentStabelBokser(fag, aar, intervall.fra, intervall.til);
    } catch (e) {
        el.innerHTML = '<p style="padding:20px; color: red;">Feil ved henting av ukeplaner.</p>';
        return;
    }

    if (bokser.length === 0) {
        el.innerHTML = `<p style="padding:20px; color: white;">Ingen ukeplaner funnet for uke ${intervall.fra}–${intervall.til}.</p>`;
        return;
    }

    const hideHeader = document.getElementById('toggle-hide-header')?.checked || false;
    el.innerHTML = `<div id="preview-stabel" class="preview-stabel">${stabelKortHtml(bokser, hideHeader)}</div>`;
}

async function renderPreview(c, d = null) {
    const el = document.getElementById(c);
    if (!el) return;
    const hideHeader = document.getElementById('toggle-hide-header')?.checked || false;
    const showAll = document.getElementById('toggle-all-fag')?.checked || false;
    const mainKopierBtn = document.getElementById('kopier-bilde-btn');

    if (c === 'preview-container') {
        if (showAll) {
            if (mainKopierBtn) mainKopierBtn.style.display = 'none';
        } else {
            if (mainKopierBtn) mainKopierBtn.style.display = 'inline-flex';
        }
    }

    // Enkeltfag med periodeplan (egne bokser) i valgt uke: hele perioden under hverandre.
    if (c === 'preview-container' && !d && !showAll) {
        const fag = document.getElementById('preview-fag-select').value;
        const uke = Number(document.getElementById('preview-uke-input')?.value || document.getElementById('uke-input').value);
        const aar = Number(document.getElementById('aar-input').value);
        const intervall = fag ? hentPeriodeIntervall(fag, aar, uke) : null;
        if (intervall) {
            await renderPreviewStabel(el, fag, intervall);
            return;
        }
    }

    if (c === 'preview-container' && showAll) {
        el.innerHTML = '<p style="padding:20px; color: white;">Laster alle fag...</p>';
        const uke = document.getElementById('preview-uke-input')?.value || document.getElementById('uke-input').value;
        const aar = document.getElementById('aar-input').value;
        const subjects = currentFagData.filter(f => f.skoleaar === currentSchoolYear);

        if (subjects.length === 0) {
            el.innerHTML = '<p style="padding:20px; color: white;">Ingen fag registrert for dette skoleåret.</p>';
            return;
        }

        try {
            // Fag med periodeplan (egne bokser) får hele perioden under hverandre, de andre bare uka.
            const boksSett = await Promise.all(subjects.map(f => hentVisningsBokser(f.navn, Number(aar), Number(uke))));

            el.innerHTML = '';
            let count = 0;
            boksSett.forEach((bokser, idx) => {
                if (bokser.length === 0) return;
                const fagnavn = subjects[idx].navn;
                const cardId = `fag-card-${idx}`;
                const wrapper = document.createElement('div');
                wrapper.className = 'fag-card-block';
                wrapper.style.marginBottom = '30px';

                // Stabelen får id-en selv, slik at «Kopier» tar med alle ukene for faget.
                const innhold = bokser[0]._stabel
                    ? `<div id="${cardId}" class="preview-stabel">${stabelKortHtml(bokser, hideHeader)}</div>`
                    : buildCardHtml(bokser[0], hideHeader, cardId);

                wrapper.innerHTML = `
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; padding: 0 2px;">
                        <span style="font-weight: 700; color: #f8fafc; font-size: 14px;"><i class="fas fa-book" style="color: #6366f1; margin-right: 6px;"></i>${fagnavn}</span>
                        <button class="btn btn-small btn-success" onclick="kopierFagBilde('${cardId}', '${fagnavn}')" style="display: inline-flex; align-items: center; gap: 6px;">
                            <i class="fas fa-copy"></i> Kopier ${fagnavn}
                        </button>
                    </div>
                    ${innhold}
                `;
                el.appendChild(wrapper);
                count++;
            });

            if (count === 0) {
                el.innerHTML = '<p style="padding:20px; color: white;">Ingen ukeplaner funnet for noen fag denne uken.</p>';
            }
        } catch (e) {
            el.innerHTML = '<p style="padding:20px; color: red;">Feil ved henting av ukeplaner.</p>';
        }
        return;
    }

    if (!d) {
        try {
            const fag = document.getElementById('preview-fag-select').value;
            if (fag) {
                const previewUke = document.getElementById('preview-uke-input')?.value || document.getElementById('uke-input').value;
                const previewAar = document.getElementById('aar-input').value;
                d = await invokeCommand('hent_plan', { uke: Number(previewUke), ar: Number(previewAar), fag: fag });
                if (d) {
                    const pi = await hentPeriodeForVisning(fag, Number(previewAar), Number(previewUke));
                    if (pi) d._periode = pi;
                }
            }
        } catch (e) { }
    }

    if (!d) {
        el.innerHTML = '<p style="padding:20px; color: white;">Ingen plan funnet.</p>';
        return;
    }

    const h = buildCardHtml(d, hideHeader, 'single-preview-card');
    if (c === 'sok-resultat-container') el.innerHTML += h;
    else el.innerHTML = h;
}

const KOPIBILDE_SKALA = 1.5;                // ~1700 px bredde for et kort, godt nok til utskrift i A4-bredde
const KOPIBILDE_MAKS_PIKSLER = 3_000_000;   // tak på bildets størrelse i piksler (før skalering)

window.kopierFagBilde = function (cardId, fagnavn) {
    const target = document.getElementById(cardId) || document.querySelector('#preview-container .preview-card');
    if (!target) return alert("Fant ikke kortet som skal kopieres.");

    // Bildet skal være skarpt nok til Word/Teams uten å bli gigantisk (treg koding og stor utklippstavle
    // på trege PC-er). Skalaen begrenses av samlet pikselflate og av canvas-grensen (~16000 px høyde).
    const flate = Math.max(1, target.offsetWidth) * Math.max(1, target.offsetHeight);
    const scale = Math.max(1, Math.min(KOPIBILDE_SKALA, Math.sqrt(KOPIBILDE_MAKS_PIKSLER / flate), 15000 / Math.max(1, target.offsetHeight)));
    // Stabler får hvit bakgrunn i bildet (mellomrommet mellom ukene), ellers blir det gjennomsiktig.
    const bakgrunn = target.classList.contains('preview-stabel') ? '#ffffff' : null;
    html2canvas(target, { scale, backgroundColor: bakgrunn, logging: false, useCORS: true }).then(c => {
        c.toBlob(async b => {
            try {
                // Har planen lenker, følger de med som tekst (klikkbar liste) i samme utklipp som bildet.
                const typer = { 'image/png': b };
                const lenker = lenkerFraKort(target);
                if (lenker.length > 0) {
                    const { html, tekst } = lenkeUtklipp(lenker, target, fagnavn, await blobTilDataUrl(b));
                    typer['text/html'] = new Blob([html], { type: 'text/html' });
                    typer['text/plain'] = new Blob([tekst], { type: 'text/plain' });
                }
                navigator.clipboard.write([new ClipboardItem(typer)]).then(() => {
                    showToast(lenker.length > 0 ? `Bilde og lenker for ${fagnavn} kopiert` : `Bilde for ${fagnavn} kopiert`);
                }).catch(() => {
                    showToast('Feil ved kopiering til utklippstavle', true);
                });
            } catch (e) {
                showToast('Nettleseren støtter ikke direkte bildekopiering', true);
            }
        });
    }).catch(() => {
        showToast('Feil ved bildegenerering', true);
    });
};

let pdfExportLastPath = null;

function openPdfExportModal() {
    const modal = document.getElementById('modal-pdf-export');
    const list = document.getElementById('pdf-export-fag-list');
    const showAll = document.getElementById('toggle-all-fag')?.checked || false;
    const singleFag = document.getElementById('preview-fag-select')?.value;
    const subjects = currentFagData.filter(f => f.skoleaar === currentSchoolYear);
    const uke = document.getElementById('preview-uke-input')?.value || document.getElementById('uke-input').value;

    const stabel = showAll || !singleFag ? null : hentPeriodeIntervall(singleFag, Number(document.getElementById('aar-input').value), Number(uke));
    document.getElementById('pdf-export-uke-label').textContent = stabel ? `${stabel.fra}–${stabel.til}` : uke;

    list.innerHTML = '';
    if (subjects.length === 0) {
        list.innerHTML = '<p style="color:#94a3b8; font-size:13px;">Ingen fag registrert for dette skoleåret.</p>';
    } else {
        subjects.forEach(f => {
            const checked = showAll || f.navn === singleFag;
            const row = document.createElement('label');
            row.className = 'switch-label';
            row.style.width = '100%';
            row.style.justifyContent = 'space-between';
            row.innerHTML = `<span>${f.navn}</span><span class="switch"><input type="checkbox" class="pdf-export-fag-checkbox" data-fag="${f.navn}" ${checked ? 'checked' : ''}><span class="slider"></span></span>`;
            list.appendChild(row);
        });
    }

    document.getElementById('pdf-export-view-select').style.display = '';
    document.getElementById('pdf-export-view-status').style.display = 'none';
    modal.style.display = 'block';
}

function closePdfExportModal() {
    document.getElementById('modal-pdf-export').style.display = 'none';
}

function showPdfExportStatus({ icon, iconColor, text, actions }) {
    document.getElementById('pdf-export-view-select').style.display = 'none';
    document.getElementById('pdf-export-view-status').style.display = '';
    document.getElementById('pdf-export-status-icon').innerHTML = `<i class="fas ${icon}" style="color:${iconColor};"></i>`;
    document.getElementById('pdf-export-status-text').textContent = text;
    document.getElementById('pdf-export-status-actions').innerHTML = actions
        .map(a => `<button class="btn ${a.cls}" data-action="${a.action}">${a.html}</button>`)
        .join('');
}

document.getElementById('lagre-pdf-btn')?.addEventListener('click', () => {
    const previewContainer = document.getElementById('preview-container');
    if (!previewContainer || !previewContainer.innerHTML.trim()) {
        showToast('Ingen plan å lagre', true);
        return;
    }
    openPdfExportModal();
});

document.getElementById('pdf-export-avbryt-btn')?.addEventListener('click', closePdfExportModal);

document.getElementById('pdf-export-status-actions')?.addEventListener('click', async (e) => {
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

let pdfBildeTeller = 0;
async function capturePdfHtmlBilde(innerHtml, widthPx, bg, bilderUt) {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'fixed';
    wrapper.style.left = '-99999px';
    wrapper.style.top = '0';
    wrapper.style.width = `${widthPx}px`;
    wrapper.innerHTML = innerHtml;
    document.body.appendChild(wrapper);
    try {
        const canvas = await html2canvas(wrapper.firstElementChild, {
            scale: PDF_BILDESKALA, backgroundColor: bg, logging: false, useCORS: true,
        });
        const dataUrl = canvas.toDataURL('image/png');
        const match = dataUrl.match(/^data:image\/png;base64,(.+)$/);
        if (!match) return null;
        const key = `bilde_${pdfBildeTeller++}`;
        bilderUt.push({ key, dataB64: match[1] });
        return key;
    } finally {
        document.body.removeChild(wrapper);
    }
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

// lenkerUt (valgfri): fylles med { bildenøkkel: [områder] } for blokkene som har lenker.
async function capturePdfBlokkgruppe(blokkHtml, widthPx, bg, bilderUt, lenkerUt) {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'fixed';
    wrapper.style.left = '-99999px';
    wrapper.style.top = '0';
    wrapper.style.width = `${widthPx}px`;
    wrapper.innerHTML = blokkHtml.join('');
    document.body.appendChild(wrapper);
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
            const match = del.toDataURL('image/png').match(/^data:image\/png;base64,(.+)$/);
            if (!match) { nokler.push(null); continue; }
            const key = `bilde_${pdfBildeTeller++}`;
            bilderUt.push({ key, dataB64: match[1] });
            nokler.push(key);
            if (lenkerUt) {
                const omraader = lenkeOmraader(blokk);
                if (omraader.length > 0) lenkerUt[key] = omraader;
            }
        }
        return nokler;
    } finally {
        document.body.removeChild(wrapper);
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
        return `<div>${buildCardHtml(plan, false, null, { visFag: plan._forste && !hideHeader, utenSkygge: true, lenkeNr: false })}</div>`;
    }
    const fagLabelHtml = hideHeader
        ? `<div style="font-family:'Inter','Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif; font-weight:700; font-size:15px; color:#0f172a; margin-bottom:6px;">${plan.fag}</div>`
        : '';
    return `<div>${fagLabelHtml}${buildCardHtml(plan, hideHeader, null, { lenkeNr: false })}</div>`;
}

function tittelHtml(uke) {
    return `<div style="font-family:'Inter','Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif; font-weight:800; font-size:30px; color:#0f172a; text-align:center;">Uke ${uke}</div>`;
}

// Logoen er lik hver gang, så bildet lages én gang og gjenbrukes.
let footerBildeData = null;
async function footerBildeNokkel(bilderUt) {
    if (!footerBildeData) {
        const html = `<div class="logo-text" style="display:inline-block; font-size:11px;"><span style="color:#0f172a;">Ukeplan</span><span style="color:#facc15;">Lager</span></div>`;
        const key = await capturePdfHtmlBilde(html, 260, null, bilderUt);
        footerBildeData = bilderUt.find(b => b.key === key)?.dataB64 || null;
        return key;
    }
    const key = `bilde_${pdfBildeTeller++}`;
    bilderUt.push({ key, dataB64: footerBildeData });
    return key;
}

document.getElementById('pdf-export-start-btn')?.addEventListener('click', async () => {
    const checkboxes = Array.from(document.querySelectorAll('.pdf-export-fag-checkbox:checked'));
    if (checkboxes.length === 0) {
        alert('Velg minst ett fag.');
        return;
    }

    const fagNavn = checkboxes.map(cb => cb.dataset.fag);
    const uke = document.getElementById('preview-uke-input')?.value || document.getElementById('uke-input').value;
    const aar = document.getElementById('aar-input').value;
    const hideHeader = document.getElementById('toggle-hide-header')?.checked || false;

    showPdfExportStatus({ icon: 'fa-spinner fa-spin', iconColor: '#6366f1', text: 'Genererer PDF...', actions: [] });

    try {
        // Samme regel som i visningen: fag med periodeplan (egne bokser) får hele perioden, de andre bare uka.
        const plansPerFag = await Promise.all(fagNavn.map(fag => hentVisningsBokser(fag, Number(aar), Number(uke))));
        const gyldigePlaner = plansPerFag.flat();

        if (gyldigePlaner.length === 0) {
            showPdfExportStatus({
                icon: 'fa-exclamation-triangle', iconColor: '#f59e0b',
                text: 'Ingen ukeplaner funnet for de valgte fagene denne uken.',
                actions: [{ action: 'close', cls: 'btn-secondary', html: 'Lukk' }],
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
        const ukeTekst = felles && intervaller.every(i => i && i.fra === felles.fra && i.til === felles.til)
            ? `${felles.fra}–${felles.til}`
            : String(uke);

        // Tittel og alle kort tegnes samlet (få html2canvas-kjøringer), og klippes til ett bilde hver.
        // Lenker i planene blir klikkbare områder over kortbildet.
        const bilder = [];
        const lenkerPerBilde = {};
        const nokler = await capturePdfBlokker(
            [tittelHtml(ukeTekst), ...gyldigePlaner.map(p => fagKortSideHtml(p, hideHeader))],
            UKEPLAN_KORTBREDDE, '#ffffff', bilder, lenkerPerBilde);
        const tittelKey = nokler[0];
        // Uker i en stabel ligger inntil hverandre i PDF-en, som i visningen.
        const sider = gyldigePlaner
            .map((p, i) => ({ key: nokler[i + 1], tett: !!p._stabel && !p._forste, lenker: lenkerPerBilde[nokler[i + 1]] || [] }))
            .filter(s => s.key);

        if (sider.length === 0) {
            showPdfExportStatus({
                icon: 'fa-exclamation-triangle', iconColor: '#ef4444',
                text: 'Kunne ikke generere sidebilder for PDF-en.',
                actions: [{ action: 'close', cls: 'btn-secondary', html: 'Lukk' }],
            });
            return;
        }

        const footerKey = await footerBildeNokkel(bilder);

        const result = await invokeCommand('lagre_forhandsvisning_som_pdf', { uke: Number(uke), ukeTekst, sider, bilder, tittelKey, footerKey });

        if (result) {
            pdfExportLastPath = result;
            showPdfExportStatus({
                icon: 'fa-check-circle', iconColor: '#43b581',
                text: `Lagret: ${result}`,
                actions: [
                    { action: 'open-folder', cls: 'btn-secondary', html: '<i class="fas fa-folder-open"></i> Åpne mappe' },
                    { action: 'open-file', cls: 'btn-success', html: '<i class="fas fa-file-pdf"></i> Åpne fil' },
                    { action: 'close', cls: 'btn-secondary', html: 'Lukk' },
                ],
            });
        } else {
            // result === null betyr at brukeren avbrøt lagre-dialogen — ingen feilmelding.
            closePdfExportModal();
        }
    } catch (e) {
        showPdfExportStatus({
            icon: 'fa-exclamation-triangle', iconColor: '#ef4444',
            text: 'Kunne ikke lagre PDF: ' + (e.message || e),
            actions: [{ action: 'close', cls: 'btn-secondary', html: 'Lukk' }],
        });
    }
});

document.getElementById('oppdater-preview-btn')?.addEventListener('click', async () => {
    await renderPreview('preview-container');
    showToast('Visning oppdatert');
});
document.getElementById('kopier-bilde-btn')?.addEventListener('click', () => {
    const stabel = document.getElementById('preview-stabel');
    const singleCard = stabel || document.getElementById('single-preview-card') || document.querySelector('#preview-container .preview-card');
    if (!singleCard) return alert("Ingen plan å kopiere.");
    const fag = document.getElementById('preview-fag-select')?.value || 'Ukeplan';
    window.kopierFagBilde(stabel ? 'preview-stabel' : 'single-preview-card', fag);
});

async function loadSearchDropdown() {
    const s = document.getElementById('sok-fag');
    s.innerHTML = '';
    currentFagData.forEach(f => {
        const o = document.createElement('option');
        o.value = f.navn;
        o.textContent = `${f.navn} (${f.skoleaar})`;
        s.appendChild(o);
    });
    s.value = document.getElementById('fag-select').value;
}

window.utforSok = async function () {
    const c = document.getElementById('sok-resultat-container');
    c.innerHTML = '<p style="color:white; padding:10px;">Søker...</p>';
    try {
        const r = await invokeCommand('sok_planer', { fag: document.getElementById('sok-fag').value, q: document.getElementById('sok-tekst').value });
        c.innerHTML = '';
        if (r.length === 0) c.innerHTML = '<p style="color:white; padding:10px;">Ingen treff funnet.</p>';
        r.forEach(d => renderPreview('sok-resultat-container', d));
    } catch (e) {
        c.innerHTML = '<p style="color:red; padding:10px;">Feil ved søk.</p>';
    }
};

async function loadTimelineDropdown() {
    const s = document.getElementById('tidslinje-fag');
    s.innerHTML = '';
    currentFagData.forEach(f => {
        const o = document.createElement('option');
        o.value = f.navn;
        o.textContent = `${f.navn} (${f.skoleaar})`;
        s.appendChild(o);
    });
    s.value = document.getElementById('fag-select').value;
    hentTidslinje();
    s.onchange = hentTidslinje;
}

async function hentTidslinje() {
    const fagNavn = document.getElementById('tidslinje-fag').value;
    const c = document.getElementById('tidslinje-liste');
    c.innerHTML = '<p style="color:white; padding: 15px;">Laster...</p>';
    try {
        const r = await invokeCommand('hent_tidslinje', { fag: fagNavn });
        c.innerHTML = '';
        if (r.length === 0) {
            c.innerHTML = '<p style="color:white; padding: 15px;">Ingen planer funnet.</p>';
            return;
        }
        const fagObj = currentFagData.find(f => f.navn === fagNavn);
        const sprak = fagObj ? fagObj.sprak || "Bokmål" : "Bokmål";
        const cfg = SPRAK_CONFIG[sprak] || SPRAK_CONFIG["Bokmål"];

        r.forEach(d => {
            const i = document.createElement('div');
            i.className = 'timeline-item';
            i.innerHTML = `<div class="timeline-info">${cfg.editorHeaders.week} ${d.uke} - ${d.år}</div><div class="timeline-tema">${d.tema || 'Uten tema'}</div>`;
            i.onclick = async () => {
                const p = await invokeCommand('hent_plan', { uke: d.uke, ar: d.år, fag: fagNavn });
                visModalMedPlan(p);
            };
            c.appendChild(i);
        });
    } catch (e) {
        c.innerHTML = '<p style="color:red; padding: 15px;">Feil ved henting av tidslinje.</p>';
    }
}

function initDate() {
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); const wk = Math.ceil((((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / 86400000) + 1) / 7) + 1;
    document.getElementById('uke-display').textContent = wk; document.getElementById('uke-input').value = wk; document.getElementById('aar-input').value = new Date().getFullYear();
    const realNextWeek = getRealWeek() + 1;
    const realNextWeekFixed = realNextWeek > 53 ? 1 : realNextWeek;
    if (wk === realNextWeekFixed) document.getElementById('uke-label').textContent = "Neste uke";
    else if (wk === getRealWeek()) document.getElementById('uke-label').textContent = "Denne uken";
    else document.getElementById('uke-label').textContent = "";
}

/* ============================================================
   ENDRINGSLOGG + "HVA ER NYTT"-POPUP
   Leser changelog.json (kopieres til dist/ av copy_icons.js).
   ============================================================ */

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
    badge.textContent = type;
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
    if (!el) return;
    el.innerHTML = '<p style="padding:16px; color:#94a3b8;">Laster endringslogg...</p>';
    let versions;
    try {
        versions = await loadChangelog();
    } catch (e) {
        console.error('Kunne ikke laste changelog.json:', e);
        el.innerHTML = '<p style="padding:16px; color:#ef4444;">Kunne ikke laste endringsloggen.</p>';
        return;
    }
    if (!versions.length) {
        el.innerHTML = '<p style="padding:16px; color:#94a3b8;">Ingen endringer registrert enda.</p>';
        return;
    }
    el.innerHTML = '';
    versions.forEach((v, idx) => {
        const card = document.createElement('div');
        card.className = 'cl-card glass-panel';

        const head = document.createElement('div');
        head.className = 'cl-card-head';
        const title = document.createElement('div');
        title.className = 'cl-card-title';
        title.textContent = `Versjon ${v.version}`;
        if (idx === 0) {
            const pill = document.createElement('span');
            pill.className = 'cl-pill';
            pill.textContent = 'Nyeste';
            title.appendChild(pill);
        }
        const date = document.createElement('div');
        date.className = 'cl-card-date';
        date.textContent = v.date || '';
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

function showWhatsNew(versionBlock) {
    const modal = document.getElementById('modal-whats-new');
    const verLabel = document.getElementById('whats-new-version');
    const list = document.getElementById('whats-new-list');
    if (!modal || !list) return;
    list.innerHTML = '';
    if (verLabel) verLabel.textContent = `Nytt i versjon ${versionBlock.version}${versionBlock.date ? ' · ' + versionBlock.date : ''}`;
    renderChangelogEntries(list, versionBlock.entries || [], true);
    modal.style.display = 'block';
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

// Kalles ved oppstart: viser popup kun når appen nettopp er oppdatert til en ny versjon.
async function maybeShowWhatsNew(currentVersion) {
    if (!currentVersion) return;
    let lastSeen = null;
    try { lastSeen = localStorage.getItem(LAST_SEEN_VERSION_KEY); } catch (e) { return; }

    if (!lastSeen) {
        // Fersk installasjon – ikke vis popup, bare husk gjeldende versjon.
        try { localStorage.setItem(LAST_SEEN_VERSION_KEY, currentVersion); } catch (e) { }
        return;
    }
    if (lastSeen === currentVersion) return;

    try {
        const versions = await loadChangelog();
        const block = versions.find(v => v.version === currentVersion) || versions[0];
        if (block) showWhatsNew(block);
    } catch (e) {
        console.error('Kunne ikke laste changelog.json:', e);
    } finally {
        try { localStorage.setItem(LAST_SEEN_VERSION_KEY, currentVersion); } catch (e) { }
    }
}

document.getElementById('whats-new-ok-btn')?.addEventListener('click', () => {
    const modal = document.getElementById('modal-whats-new');
    if (modal) modal.style.display = 'none';
});
document.getElementById('show-whats-new-btn')?.addEventListener('click', () => openLatestWhatsNew());

async function checkTauriUpdate(manual = false) {
    const notif = document.getElementById('notification');
    const notifMsg = document.getElementById('notification-message');
    const notifSubMsg = document.getElementById('notification-submessage');
    const restartBtn = document.getElementById('restart-button');
    const progressContainer = document.getElementById('update-progress-container');
    const progressBar = document.getElementById('update-progress-bar');
    const manualStatus = document.getElementById('manual-update-status');
    const manualBtn = document.getElementById('check-update-manual-btn');

    if (manual && manualStatus) {
        manualStatus.textContent = "Søker etter oppdateringer...";
        manualStatus.style.color = "#94a3b8";
        if (manualBtn) manualBtn.disabled = true;
    }

    try {
        if (window.__TAURI__ && window.__TAURI__.updater) {
            const update = await window.__TAURI__.updater.check();
            if (update) {
                console.log("Oppdatering funnet:", update);
                if (manual && manualStatus) {
                    manualStatus.textContent = `Ny versjon v${update.version} er tilgjengelig!`;
                    manualStatus.style.color = "#22c55e";
                }
                if (notif) {
                    if (notifMsg) notifMsg.textContent = `Ny versjon v${update.version} er tilgjengelig!`;
                    if (notifSubMsg) notifSubMsg.textContent = 'Klikk for å laste ned og restarte automatisk.';
                    if (progressContainer) progressContainer.style.display = 'none';
                    if (progressBar) progressBar.style.width = '0%';
                    notif.style.display = 'flex';
                }
                if (restartBtn) {
                    restartBtn.disabled = false;
                    restartBtn.innerHTML = '<i class="fas fa-sync-alt"></i> Oppdater nå';
                    restartBtn.onclick = async () => {
                        restartBtn.disabled = true;
                        restartBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Forbereder...';
                        if (progressContainer) progressContainer.style.display = 'block';
                        if (notifSubMsg) notifSubMsg.textContent = 'Forbereder oppdatering...';

                        // 1. Frigjør backend-prosesser slik at filer ikke er låst ved overskriving
                        try {
                            await invokeCommand('prepare_for_update');
                        } catch (e) {
                            console.warn("Kunne ikke kjøre prepare_for_update:", e);
                        }

                        let downloaded = 0;
                        let contentLength = 0;

                        try {
                            await update.downloadAndInstall((event) => {
                                switch (event.event) {
                                    case 'Started':
                                        contentLength = event.data.contentLength || 0;
                                        if (progressContainer) progressContainer.style.display = 'block';
                                        restartBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Laster ned...';
                                        if (notifSubMsg) notifSubMsg.textContent = 'Laster ned...';
                                        break;
                                    case 'Progress':
                                        downloaded += event.data.chunkLength;
                                        if (contentLength > 0 && progressBar) {
                                            const pct = Math.min(100, Math.round((downloaded / contentLength) * 100));
                                            progressBar.style.width = `${pct}%`;
                                            const mb = (downloaded / (1024 * 1024)).toFixed(1);
                                            const totalMb = (contentLength / (1024 * 1024)).toFixed(1);
                                            if (notifSubMsg) notifSubMsg.textContent = `Laster ned: ${pct}% (${mb}/${totalMb} MB)`;
                                        }
                                        break;
                                    case 'Finished':
                                        if (progressBar) progressBar.style.width = '100%';
                                        if (notifSubMsg) notifSubMsg.textContent = 'Installerer og starter på nytt...';
                                        restartBtn.innerHTML = '<i class="fas fa-check"></i> Installert!';
                                        break;
                                }
                            });

                            if (notifSubMsg) notifSubMsg.textContent = 'Starter på nytt...';
                            await new Promise(r => setTimeout(r, 600));
                            await invokeCommand('restart_app');
                        } catch (err) {
                            console.error("Oppdateringsfeil:", err);
                            if (notifSubMsg) notifSubMsg.textContent = 'Feil: ' + (err.message || err);
                            restartBtn.disabled = false;
                            restartBtn.innerHTML = '<i class="fas fa-redo"></i> Prøv igjen';
                        }
                    };
                }
            } else {
                if (manual && manualStatus) {
                    manualStatus.textContent = "Du har allerede nyeste versjon!";
                    manualStatus.style.color = "#43b581";
                }
            }
        } else {
            if (manual && manualStatus) {
                manualStatus.textContent = "Oppdateringsfunksjon krever installert desktop-app.";
                manualStatus.style.color = "#f59e0b";
            }
        }
    } catch (e) {
        console.error("Feil ved sjekk etter oppdatering:", e);
        if (manual && manualStatus) {
            manualStatus.textContent = "Feil ved sjekk: " + (e.message || e);
            manualStatus.style.color = "#ef4444";
        }
    } finally {
        if (manual && manualBtn) {
            manualBtn.disabled = false;
        }
    }
}

document.getElementById('close-notification-btn')?.addEventListener('click', () => {
    const notif = document.getElementById('notification');
    if (notif) notif.style.display = 'none';
});

document.getElementById('check-update-manual-btn')?.addEventListener('click', () => {
    checkTauriUpdate(true);
});


// ============================================================================
// PERIODEPLAN – flere uker som deler innhold («levende kobling»).
// Knapp i Planlegger: velg uker → skriv som normalt. Endring i én uke
// oppdaterer resten. Innholdet ligger materialisert i hver ukesrad, så
// Visning/PDF/deling er uendret.
// ============================================================================

let periodeUkerModus = 'ny';    // 'ny' | 'endre'
let periodeEndrerId = null;      // periode_id ved 'endre'
let periodePendingUker = null;   // ventende valg mens kollisjonsdialogen er åpen
let sistePeriodeInfo = null;     // { periodeId, startUke, sluttUke } for gjeldende uke

function periodeEditorInnhold() {
    return {
        tema: document.getElementById('tema-input').value || null,
        aktivitet: quillAkt.root.innerHTML,
        arbeidskrav: quillKrav.root.innerHTML
    };
}

function apnePeriodeUkerModal(modus, startUke, sluttUke, periodeId) {
    if (!activeEditorFag) { showToast('Velg et fag først', true); return; }
    periodeUkerModus = modus;
    periodeEndrerId = periodeId || null;
    const gjeldendeUke = parseInt(document.getElementById('uke-input').value) || getRealWeek();
    document.getElementById('modal-periode-uker-tittel').innerHTML = (modus === 'endre' || modus === 'stabel')
        ? '<i class="fas fa-layer-group" style="color:#818cf8;"></i> Endre uker for periodeplanen'
        : '<i class="fas fa-layer-group" style="color:#818cf8;"></i> Lag periodeplan';
    // Valget mellom egne bokser og felles boks gis bare når en ny periodeplan lages.
    const beskrivelse = document.getElementById('periode-uker-beskrivelse');
    document.getElementById('periode-modus-valg').style.display = 'flex';
    document.querySelector(`input[name="periode-modus"][value="${modus === 'endre' ? 'delt' : 'egne'}"]`).checked = true;
    beskrivelse.style.display = 'none';
    oppdaterModusHint();
    document.getElementById('periode-uker-start').value = startUke || gjeldendeUke;
    document.getElementById('periode-uker-slutt').value = sluttUke || Math.min(gjeldendeUke + 3, 53);
    document.getElementById('periode-uker-status').textContent = '';
    document.getElementById('modal-periode-uker').style.display = 'block';
}

// Forklarer hva et bytte av modus gjør med ukene som allerede har innhold.
function oppdaterModusHint() {
    const hint = document.getElementById('periode-modus-hint');
    if (!hint) return;
    const valgt = document.querySelector('input[name="periode-modus"]:checked')?.value;
    let tekst = '';
    if (periodeUkerModus === 'stabel' && valgt === 'delt') {
        tekst = 'Innholdet fra første uke i intervallet brukes for alle ukene. Du får bekrefte før innhold i de andre ukene overskrives.';
    } else if (periodeUkerModus === 'endre' && valgt === 'egne') {
        tekst = 'Koblingen fjernes. Hver uke beholder innholdet den har nå, og kan redigeres for seg.';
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

    if (!fag) { status.textContent = 'Velg et fag først.'; return; }
    if (!startUke || !sluttUke || startUke < 1 || sluttUke > 53) { status.textContent = 'Oppgi gyldige uker (1–53).'; return; }
    if (startUke > sluttUke) { status.textContent = 'Fra-uke kan ikke være etter til-uke.'; return; }

    // Flush eventuell ulagret editor-tekst først, så DB-en er fersk.
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        await utførLagring(true);
    }

    // Egne bokser per uke: ingen delt innhold, så ingen kollisjonssjekk. Eksisterende
    // innhold i ukene vises og kan redigeres i hver sin boks.
    const valgtModus = document.querySelector('input[name="periode-modus"]:checked')?.value;
    if (valgtModus === 'egne') {
        if (sluttUke <= startUke) { status.textContent = 'Egne bokser trenger minst to uker.'; return; }
        if (sluttUke - startUke + 1 > STABEL_MAKS_UKER) { status.textContent = `Maks ${STABEL_MAKS_UKER} uker om gangen.`; return; }
        document.getElementById('modal-periode-uker').style.display = 'none';
        // Fra en eksisterende felles boks: fjern koblingen, ukene beholder innholdet sitt.
        if (periodeUkerModus === 'endre' && periodeEndrerId) {
            try {
                await invokeCommand('koble_fra_periode', { fag, ar: aar, periodeId: periodeEndrerId });
            } catch (e) {
                console.error(e);
                showToast('Kunne ikke fjerne kobling', true);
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
            if (!kilde) { status.textContent = 'Fant ikke innhold å bruke.'; return; }
            p.fraStabel = true;
            p.innhold = {
                tema: kilde.tema.value || null,
                aktivitet: kilde.quillAkt.root.innerHTML,
                arbeidskrav: kilde.quillKrav.root.innerHTML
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
        status.textContent = 'Feil: ' + e;
    }
}

function visPeriodeKollisjon(uker) {
    const liste = document.getElementById('periode-kollisjon-liste');
    liste.innerHTML = '';
    uker.forEach(u => {
        const rad = document.createElement('label');
        rad.className = 'periode-kollisjon-rad';
        rad.innerHTML = `<input type="checkbox" value="${u}" checked><span>Uke ${u} – overskriv eksisterende innhold</span>`;
        liste.appendChild(rad);
    });
    document.getElementById('modal-periode-uker').style.display = 'none';
    document.getElementById('modal-periode-kollisjon').style.display = 'block';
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
        showToast(p.modus === 'endre' ? 'Periodeplanen oppdatert' : `Periodeplan for uke ${p.startUke}–${p.sluttUke} opprettet`);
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
        showToast('Feil ved lagring av periodeplan', true);
    }
}

// ---------------------------------------------------------------------------
// PERIODEPLAN – egne bokser per uke. Hver uke i intervallet får en vanlig ukerad
// (Tema / Aktivitet / Arbeidskrav) under hverandre. Uketekstene er helt vanlige,
// uavhengige ukeplaner; bare intervallet huskes (per fag og år), i databasen.
// ---------------------------------------------------------------------------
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
function stabelMalAktivitet(quill, fag, cfg) {
    if (!fag || !fag.dager) return;
    fag.dager.forEach(d => {
        quill.insertText(quill.getLength() - 1, (cfg.days[d] || d) + ":", 'bold', true);
        quill.insertText(quill.getLength() - 1, "\n\n");
    });
}

function stabelMalKrav(quill, fag, cfg, uke) {
    if (!fag || !fag.leksedager) return;
    const nesteUke = uke >= 52 ? 1 : uke + 1;
    const dayOrder = { "Mandag": 1, "Tirsdag": 2, "Onsdag": 3, "Torsdag": 4, "Fredag": 5, "Mandag (neste uke)": 6 };
    [...fag.leksedager].sort((a, b) => (dayOrder[a] || 99) - (dayOrder[b] || 99)).forEach(d => {
        const labelFunc = cfg.homeworkLabels[d];
        const label = typeof labelFunc === 'function' ? labelFunc(nesteUke)
            : typeof labelFunc === 'string' ? labelFunc
            : "Til " + d.toLowerCase() + ":";
        quill.insertText(quill.getLength() - 1, label, 'bold', true);
        quill.insertText(quill.getLength() - 1, "\n\n");
    });
}

function byggStabelRad(uke, aar, plan, fag, cfg) {
    const rad = document.createElement('div');
    rad.className = 'editor-grid stabel-rad';
    rad.innerHTML = `
        <div>
            <div class="col-header col-uke">${cfg.editorHeaders.week}</div>
            <div class="col-uke-content glass-panel"><div class="week-display-container"><h2>${uke}</h2></div></div>
        </div>
        <div>
            <div class="col-header col-tema">${cfg.editorHeaders.topic}</div>
            <textarea class="glass-input stabel-tema" spellcheck="false" autocomplete="off"></textarea>
        </div>
        <div>
            <div class="col-header col-akt">${cfg.editorHeaders.activities}</div>
            <div class="stabel-akt"></div>
        </div>
        <div>
            <div class="col-header col-krav">${cfg.editorHeaders.homework}</div>
            <div class="stabel-krav"></div>
        </div>`;

    const temaEl = rad.querySelector('.stabel-tema');
    temaEl.placeholder = cfg.editorHeaders.topicPlaceholder;
    temaEl.value = plan ? (plan.tema || '') : '';

    const qA = new Quill(rad.querySelector('.stabel-akt'), quillOptions);
    const qK = new Quill(rad.querySelector('.stabel-krav'), quillOptions);
    klargjorLenkeEditor(qA); klargjorLenkeEditor(qK);
    qA.root.setAttribute('spellcheck', 'false'); qK.root.setAttribute('spellcheck', 'false');
    setupEmojiPicker(qA); setupEmojiPicker(qK);

    if (plan && plan.aktivitet) qA.root.innerHTML = plan.aktivitet;
    else stabelMalAktivitet(qA, fag, cfg);
    if (plan && plan.arbeidskrav) qK.root.innerHTML = plan.arbeidskrav;
    else stabelMalKrav(qK, fag, cfg, uke);

    const r = { uke, aar, tema: temaEl, quillAkt: qA, quillKrav: qK, dirty: false };
    const merkEndret = () => { if (isLoadingData) return; r.dirty = true; triggerAutoSave(); };
    temaEl.addEventListener('input', merkEndret);
    qA.on('text-change', (delta, oldDelta, source) => { if (source === 'user') merkEndret(); });
    qK.on('text-change', (delta, oldDelta, source) => { if (source === 'user') merkEndret(); });
    return { rad, r };
}

async function visStabelEditor(fagNavn, aar, fra, til) {
    isLoadingData = true;
    try {
        const fag = currentFagData.find(f => f.navn === fagNavn);
        const cfg = SPRAK_CONFIG[(fag && fag.sprak) || "Bokmål"] || SPRAK_CONFIG["Bokmål"];
        const uker = [];
        for (let u = fra; u <= til; u++) uker.push(u);

        const planer = await Promise.all(uker.map(u =>
            invokeCommand('hent_plan', { uke: u, ar: aar, fag: fagNavn }).catch(() => null)));

        // Brukeren kan ha byttet fag mens ukene ble hentet.
        if (document.getElementById('fag-select')?.value !== fagNavn) return;

        stabelState = { fag: fagNavn, aar, fra, til };
        stabelRader = [];
        const beholder = document.getElementById('stabel-editor');
        beholder.innerHTML = '';
        uker.forEach((u, i) => {
            const { rad, r } = byggStabelRad(u, aar, planer[i], fag, cfg);
            beholder.appendChild(rad);
            stabelRader.push(r);
        });

        beholder.style.display = '';
        document.getElementById('editor-grid-enkel').style.display = 'none';
        // Knapper som bare gjelder én uke skjules mens flere uker redigeres.
        ['sist-uke-btn', 'nullstill-uke-btn', 'share-btn', 'import-modal-btn'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
        document.getElementById('stabel-banner-tekst').textContent =
            `Periodeplan: egne bokser for uke ${fra}–${til}. Hver uke lagres for seg.`;
        document.getElementById('stabel-banner').style.display = 'flex';

        activeEditorFag = fagNavn;
        activeEditorUke = String(fra);
        activeEditorAar = String(aar);
        document.getElementById('uke-input').value = fra;
        document.getElementById('uke-display').textContent = fra;
        // Egne bokser erstatter en eventuell felles-boks-banner (f.eks. rett etter «Vis alle uker under hverandre»).
        oppdaterPeriodeBanner(null);
    } finally {
        setTimeout(() => {
            isLoadingData = false;
            isEditorDirty = false;
            stabelRader.forEach(r => { r.dirty = false; });
        }, 100);
    }
}

function skjulStabelEditor() {
    stabelState = null;
    stabelRader = [];
    const beholder = document.getElementById('stabel-editor');
    if (beholder) { beholder.innerHTML = ''; beholder.style.display = 'none'; }
    const enkel = document.getElementById('editor-grid-enkel');
    if (enkel) enkel.style.display = '';
    ['sist-uke-btn', 'nullstill-uke-btn', 'share-btn', 'import-modal-btn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = '';
    });
    const banner = document.getElementById('stabel-banner');
    if (banner) banner.style.display = 'none';
}

async function aktiverStabel(fag, aar, fra, til) {
    await lagreStabelValg(fag, aar, fra, til);
    await visStabelEditor(fag, aar, fra, til);
    showToast(`Egne bokser for uke ${fra}–${til}`);
}

async function avsluttStabel() {
    if (!stabelState) return;
    const { fag, aar } = stabelState;
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        await utførLagring(true);
    }
    await fjernStabelValg(fag, aar);
    skjulStabelEditor();
    await loadPlan();
}

async function lagreStabelRader(erAutolagring) {
    if (!stabelState) return;
    const fag = stabelState.fag;
    const btn = document.getElementById('lagre-btn');
    if (!erAutolagring && btn) { btn.textContent = "Lagrer..."; btn.disabled = true; }
    try {
        for (const r of stabelRader) {
            if (!r.dirty) continue;
            const payload = {
                uke: r.uke, ar: r.aar, fag,
                tema: r.tema.value,
                aktivitet: r.quillAkt.root.innerHTML,
                arbeidskrav: r.quillKrav.root.innerHTML
            };
            await invokeCommand('lagre_plan', payload);
            try {
                await invokeCommand('propager_til_periode', { ...payload });
            } catch (e) { console.error('Kunne ikke propagere til periodeplan:', e); }
            r.dirty = false;
        }
        isEditorDirty = false;
        if (!erAutolagring) showToast('Periodeplan lagret');
        if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    } catch (e) {
        showToast('Feil ved lagring', true);
    } finally {
        if (!erAutolagring && btn) {
            btn.innerHTML = '<i class="fas fa-save"></i> Lagre';
            btn.disabled = false;
        }
    }
}

document.getElementById('stabel-endre-btn')?.addEventListener('click', () => {
    if (stabelState) apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
});
document.getElementById('stabel-delt-btn')?.addEventListener('click', () => {
    if (!stabelState) return;
    apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
    document.querySelector('input[name="periode-modus"][value="delt"]').checked = true;
    oppdaterModusHint();
});
document.getElementById('stabel-avslutt-btn')?.addEventListener('click', avsluttStabel);

function oppdaterPeriodeBanner(info) {
    const banner = document.getElementById('periode-banner');
    if (!banner) return;
    sistePeriodeInfo = info || null;

    // Uke-kolonnen viser intervallet (ikke «neste uke») når boksen gjelder flere uker.
    const ukeDisplay = document.getElementById('uke-display');
    if (ukeDisplay) {
        if (info) {
            ukeDisplay.textContent = `${info.startUke}–${info.sluttUke}`;
            ukeDisplay.classList.add('uke-intervall');
            const ukeLabel = document.getElementById('uke-label');
            if (ukeLabel) ukeLabel.textContent = '';
        } else {
            ukeDisplay.classList.remove('uke-intervall');
            if (activeEditorUke) ukeDisplay.textContent = activeEditorUke;
        }
    }

    if (!info) { banner.style.display = 'none'; return; }
    document.getElementById('periode-banner-tekst').textContent =
        `Periodeplan for uke ${info.startUke}–${info.sluttUke}. Det du skriver her gjelder alle ukene i intervallet.`;
    banner.style.display = 'flex';
}

function apnePeriodeFrakoblingModal() {
    if (!sistePeriodeInfo || !activeEditorFag) return;
    document.getElementById('periode-frakobling-uke').textContent = activeEditorUke;
    document.getElementById('periode-frakobling-intervall').textContent =
        `${sistePeriodeInfo.startUke}–${sistePeriodeInfo.sluttUke}`;
    document.getElementById('modal-periode-frakobling').style.display = 'block';
}

async function utforFrakobling(kommando, args, melding) {
    document.getElementById('modal-periode-frakobling').style.display = 'none';
    try {
        await invokeCommand(kommando, args);
        showToast(melding);
        await loadPlan();
    } catch (e) {
        console.error(e);
        showToast('Kunne ikke fjerne kobling', true);
    }
}

document.getElementById('periodeplan-btn')?.addEventListener('click', () => {
    if (stabelState) {
        apnePeriodeUkerModal('stabel', stabelState.fra, stabelState.til);
    } else if (sistePeriodeInfo) {
        apnePeriodeUkerModal('endre', sistePeriodeInfo.startUke, sistePeriodeInfo.sluttUke, sistePeriodeInfo.periodeId);
    } else {
        apnePeriodeUkerModal('ny');
    }
});
document.getElementById('periode-stabel-btn')?.addEventListener('click', async () => {
    if (!sistePeriodeInfo || !activeEditorFag) return;
    const { periodeId, startUke, sluttUke } = sistePeriodeInfo;
    if (sluttUke - startUke + 1 > STABEL_MAKS_UKER) { showToast(`Maks ${STABEL_MAKS_UKER} uker om gangen`, true); return; }
    const fag = activeEditorFag;
    const aar = Number(activeEditorAar);
    if (autoSaveTimer || isEditorDirty) {
        if (autoSaveTimer) clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
        await utførLagring(true);
    }
    try {
        await invokeCommand('koble_fra_periode', { fag, ar: aar, periodeId });
    } catch (e) {
        console.error(e);
        showToast('Kunne ikke fjerne kobling', true);
        return;
    }
    oppdaterPeriodeBanner(null);
    await aktiverStabel(fag, aar, startUke, sluttUke);
});
document.getElementById('periode-endre-btn')?.addEventListener('click', () => {
    if (sistePeriodeInfo) apnePeriodeUkerModal('endre', sistePeriodeInfo.startUke, sistePeriodeInfo.sluttUke, sistePeriodeInfo.periodeId);
});
document.getElementById('periode-koble-fra-btn')?.addEventListener('click', apnePeriodeFrakoblingModal);
document.getElementById('periode-frakobling-avbryt-btn')?.addEventListener('click', () => {
    document.getElementById('modal-periode-frakobling').style.display = 'none';
});
document.getElementById('periode-frakobling-en-btn')?.addEventListener('click', () => {
    utforFrakobling('los_uke_fra_periode',
        { fag: activeEditorFag, ar: Number(activeEditorAar), uke: Number(activeEditorUke) },
        `Uke ${activeEditorUke} er tatt ut av periodeplanen`);
});
document.getElementById('periode-frakobling-alle-btn')?.addEventListener('click', () => {
    if (!sistePeriodeInfo) return;
    utforFrakobling('koble_fra_periode',
        { fag: activeEditorFag, ar: Number(activeEditorAar), periodeId: sistePeriodeInfo.periodeId },
        'Periodeplanen er oppløst');
});
document.getElementById('periode-uker-avbryt-btn')?.addEventListener('click', () => {
    document.getElementById('modal-periode-uker').style.display = 'none';
});
document.getElementById('periode-uker-ok-btn')?.addEventListener('click', bekreftPeriodeUker);
document.getElementById('periode-kollisjon-avbryt-btn')?.addEventListener('click', () => {
    document.getElementById('modal-periode-kollisjon').style.display = 'none';
    periodePendingUker = null;
});
document.getElementById('periode-kollisjon-alle-btn')?.addEventListener('click', () => {
    document.querySelectorAll('#periode-kollisjon-liste input[type="checkbox"]').forEach(cb => cb.checked = true);
});
document.getElementById('periode-kollisjon-bekreft-btn')?.addEventListener('click', () => {
    if (!periodePendingUker) return;
    const valgte = [...document.querySelectorAll('#periode-kollisjon-liste input[type="checkbox"]:checked')].map(cb => Number(cb.value));
    utforPeriode(periodePendingUker, valgte);
    periodePendingUker = null;
});

async function initApp() {
    initDate();
    await lastInnstillinger();
    if (window.__TAURI__ && window.__TAURI__.app) {
        try {
            const ver = await window.__TAURI__.app.getVersion();
            const badge = document.getElementById('app-version-badge');
            const sidebarVer = document.getElementById('sidebar-version');
            if (badge) badge.textContent = `v${ver}`;
            if (sidebarVer) sidebarVer.textContent = `v${ver}`;
            await maybeShowWhatsNew(ver);
        } catch (e) { }
    }
    try {
        await loadSubjects();
        checkTauriUpdate();
    } catch (e) {
        console.error("Feil ved oppstart:", e);
    }
}

initApp();