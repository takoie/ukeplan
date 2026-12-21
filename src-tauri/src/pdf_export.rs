use std::collections::BTreeMap;

use printpdf::*;
use serde::Deserialize;
use tauri::{AppHandle, Window};
use tauri_plugin_dialog::DialogExt;

const MM_TO_PT: f32 = 2.834_645_7;
const PAGE_W: f32 = 210.0 * MM_TO_PT;
const PAGE_H: f32 = 297.0 * MM_TO_PT;
const MARGIN: f32 = 10.0 * MM_TO_PT;
const KORT_MELLOMROM: f32 = 6.0 * MM_TO_PT;
const TETT_OVERLAPP: f32 = 0.3;
const TITTEL_MELLOMROM: f32 = 5.0 * MM_TO_PT;
const FOOTER_MELLOMROM: f32 = 2.0 * MM_TO_PT;
const FOOTER_DPI: f32 = 300.0;
const FOOTER_MAKS_BREDDE: f32 = 22.0 * MM_TO_PT;

#[derive(Deserialize)]
pub struct PdfBilde {
    key: String,
    #[serde(rename = "dataB64")]
    data_b64: String,
}

/// Klikkbart område på et kort. Posisjon og størrelse er andeler (0–1) av bildets bredde og høyde,
/// med `y` målt fra toppen av bildet.
#[derive(Deserialize)]
pub struct PdfLenke {
    x: f32,
    y: f32,
    b: f32,
    h: f32,
    url: String,
}

#[derive(Deserialize)]
pub struct PdfSide {
    key: String,
    /// Kortet hører sammen med kortet over (uker i samme periode): plasseres helt inntil, uten mellomrom.
    tett: Option<bool>,
    /// Lenker på kortet, som legges som klikkbare områder over bildet.
    lenker: Option<Vec<PdfLenke>>,
}

/// Bare vanlige nettadresser, e-post og telefon blir klikkbare i PDF-en.
fn er_trygg_lenke(url: &str) -> bool {
    ["http://", "https://", "mailto:", "tel:"].iter().any(|p| url.starts_with(p))
}

// async: eiervinduet må svare mens Windows-dialogen er åpen, så den kan ikke kjøre på hovedtråden.
#[tauri::command(async)]
pub fn lagre_forhandsvisning_som_pdf(
    app: AppHandle,
    window: Window,
    uke: i32,
    uke_tekst: Option<String>,
    sider: Vec<PdfSide>,
    bilder: Vec<PdfBilde>,
    tittel_key: Option<String>,
    footer_key: Option<String>,
) -> Result<Option<String>, String> {
    if sider.is_empty() {
        return Err("Ingen fag valgt".to_string());
    }

    // Ved flere uker («41–44») brukes intervallet i filnavnet, ellers bare ukenummeret.
    let uke_i_filnavn = match uke_tekst.as_deref() {
        Some(t) if !t.trim().is_empty() => t.replace('–', "-"),
        _ => uke.to_string(),
    };
    crate::dialog::sentrer_neste(&window);
    let sti = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Lagre som PDF")
        .set_file_name(&format!("Ukeplan - Uke{}.pdf", uke_i_filnavn))
        .add_filter("PDF", &["pdf"])
        .blocking_save_file();

    let Some(path) = sti else {
        return Ok(None); // brukeren avbrøt dialogen
    };

    let path_str = match path {
        tauri_plugin_dialog::FilePath::Path(p) => p.to_string_lossy().to_string(),
        _ => return Err("Ugyldig filsti".to_string()),
    };

    let mut bilde_data: BTreeMap<String, RawImage> = BTreeMap::new();
    for b in &bilder {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let Ok(bytes) = STANDARD.decode(&b.data_b64) else {
            continue;
        };
        let mut warnings = Vec::new();
        if let Ok(raw) = RawImage::decode_from_bytes(&bytes, &mut warnings) {
            bilde_data.insert(b.key.clone(), raw);
        }
    }

    let mut doc = PdfDocument::new("Ukeplan");
    let mut pages = Vec::new();

    let content_w = PAGE_W - 2.0 * MARGIN;
    let content_h_full = PAGE_H - 2.0 * MARGIN;

    // Skalerer et bilde til en gitt maks-bredde (bevarer sideforhold) og lager
    // UseXobject-operasjonen som plasserer det sentrert horisontalt ved gitt
    // avstand `y_from_top` fra toppen av innholdsområdet.
    let make_op = |doc: &mut PdfDocument, raw: &RawImage, max_w: f32, y_from_top: f32| -> (Op, f32) {
        let img_ratio = raw.height as f32 / raw.width as f32;
        let draw_w = max_w;
        let draw_h = draw_w * img_ratio;
        let id = doc.add_image(raw);
        let x = MARGIN + (content_w - draw_w) / 2.0;
        let y = PAGE_H - MARGIN - y_from_top - draw_h;
        let dpi = raw.width as f32 * 72.0 / draw_w;
        (
            Op::UseXobject {
                id,
                transform: XObjectTransform {
                    translate_x: Some(Pt(x)),
                    translate_y: Some(Pt(y)),
                    dpi: Some(dpi),
                    ..Default::default()
                },
            },
            draw_h,
        )
    };

    // Footeren tegnes i sin naturlige størrelse ved en fast DPI (ikke strukket
    // til å fylle en bredde) - ellers ville krymping av skriften i skjermbildet
    // ikke hatt noen effekt på hvor stor logoen ble på papiret.
    let footer_natural = |raw: &RawImage| -> (f32, f32) {
        let w = raw.width as f32 * 72.0 / FOOTER_DPI;
        let h = raw.height as f32 * 72.0 / FOOTER_DPI;
        if w > FOOTER_MAKS_BREDDE {
            let skala = FOOTER_MAKS_BREDDE / w;
            (w * skala, h * skala)
        } else {
            (w, h)
        }
    };

    let tittel_raw = tittel_key.as_ref().and_then(|k| bilde_data.get(k));
    let footer_raw = footer_key.as_ref().and_then(|k| bilde_data.get(k));

    // Footeren reserverer samme plass nederst på hver side.
    let footer_reserve = footer_raw
        .map(|raw| footer_natural(raw).1 + FOOTER_MELLOMROM)
        .unwrap_or(0.0);
    let content_h = content_h_full - footer_reserve;

    let finalize_page = |doc: &mut PdfDocument, mut ops: Vec<Op>| -> PdfPage {
        if let Some(raw) = footer_raw {
            let (draw_w, draw_h) = footer_natural(raw);
            let id = doc.add_image(raw);
            let x = MARGIN + (content_w - draw_w) / 2.0;
            let y = PAGE_H - MARGIN - content_h - FOOTER_MELLOMROM - draw_h;
            let dpi = raw.width as f32 * 72.0 / draw_w;
            ops.push(Op::UseXobject {
                id,
                transform: XObjectTransform {
                    translate_x: Some(Pt(x)),
                    translate_y: Some(Pt(y)),
                    dpi: Some(dpi),
                    ..Default::default()
                },
            });
        }
        PdfPage::new(Mm(210.0), Mm(297.0), ops)
    };

    let mut page_ops: Vec<Op> = Vec::new();
    let mut cursor_y = 0.0_f32; // avstand fra toppen av innholdsområdet, nedover

    if let Some(raw) = tittel_raw {
        let (op, draw_h) = make_op(&mut doc, raw, content_w, 0.0);
        page_ops.push(op);
        cursor_y = draw_h + TITTEL_MELLOMROM;
    }

    // Sant når siste element på siden er et kort med KORT_MELLOMROM lagt til under seg.
    let mut sist_var_kort = false;

    for s in &sider {
        let Some(raw) = bilde_data.get(&s.key) else {
            continue;
        };
        if raw.width == 0 || raw.height == 0 {
            continue;
        }
        let img_ratio = raw.height as f32 / raw.width as f32;
        let mut max_w = content_w;
        let mut draw_h = max_w * img_ratio;
        if draw_h > content_h {
            // Ett enkelt fagkort er høyere enn en hel side - skaler ned i stedet
            // for å dele det opp over flere sider.
            draw_h = content_h;
            max_w = draw_h / img_ratio;
        }

        // Uker i samme periode ligger helt inntil forrige kort (med en hårfin overlapp så det
        // ikke blir en synlig strek mellom bildene), slik at de leses som ett samlet ark.
        let tett = s.tett.unwrap_or(false) && sist_var_kort;
        let mut start_y = if tett {
            cursor_y - KORT_MELLOMROM - TETT_OVERLAPP
        } else {
            cursor_y
        };

        // Hvis kortet ikke får plass i resten av gjeldende side, start ny side
        // i stedet for å risikere at kortet blir delt opp.
        if cursor_y > 0.0 && start_y + draw_h > content_h {
            pages.push(finalize_page(&mut doc, std::mem::take(&mut page_ops)));
            start_y = 0.0;
        }

        let (op, draw_h) = make_op(&mut doc, raw, max_w, start_y);
        page_ops.push(op);

        // Lenkene på kortet blir usynlige, klikkbare områder over bildet (PDF-koordinater: origo nede til venstre).
        let bilde_x = MARGIN + (content_w - max_w) / 2.0;
        let bilde_topp = PAGE_H - MARGIN - start_y;
        for l in s.lenker.iter().flatten().filter(|l| er_trygg_lenke(&l.url)) {
            let rect = Rect {
                x: Pt(bilde_x + l.x * max_w),
                y: Pt(bilde_topp - (l.y + l.h) * draw_h),
                width: Pt(l.b * max_w),
                height: Pt(l.h * draw_h),
                mode: None,
                winding_order: None,
            };
            page_ops.push(Op::LinkAnnotation {
                link: LinkAnnotation::new(
                    rect,
                    Actions::Uri(l.url.clone()),
                    Some(BorderArray::Solid([0.0, 0.0, 0.0])),
                    Some(ColorArray::Transparent),
                    Some(HighlightingMode::None),
                ),
            });
        }

        cursor_y = start_y + draw_h + KORT_MELLOMROM;
        sist_var_kort = true;
    }

    if !page_ops.is_empty() {
        pages.push(finalize_page(&mut doc, page_ops));
    }

    if pages.is_empty() {
        return Err("Ingen bilder å lagre".to_string());
    }

    // printpdf skalerer som standard ned alle bilder over 2 MB rå pikseldata (nærmeste nabo), og nesten alle
    // kort er større enn det. Det ga kornet tekst på ~140–200 dpi i stedet for ~300 dpi. Bildene lagres
    // derfor uendret og uten tap (Flate).
    let lagring = PdfSaveOptions {
        image_optimization: Some(ImageOptimizationOptions {
            max_image_size: None,
            format: Some(ImageCompression::Flate),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut warnings = Vec::new();
    let bytes = doc.with_pages(pages).save(&lagring, &mut warnings);

    std::fs::write(&path_str, &bytes).map_err(|e| e.to_string())?;

    Ok(Some(path_str))
}

#[tauri::command]
pub fn apne_pdf_fil(sti: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&sti)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&sti)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&sti)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn vis_pdf_i_utforsker(sti: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        // explorer.exe sin egen kommandolinje-parsing for /select, er kresen på
        // mellomrom i stien - Rusts vanlige (og korrekte) automatiske sitering av
        // hele argumentet ("/select,C:\... med mellomrom") forvirrer explorer,
        // som da faller tilbake til en standardmappe. Bygg derfor `/select,"<sti>"`
        // som ett rått argument, slik explorer selv forventer det.
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", sti))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &sti])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mappe = std::path::Path::new(&sti)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or(sti);
        std::process::Command::new("xdg-open")
            .arg(mappe)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
