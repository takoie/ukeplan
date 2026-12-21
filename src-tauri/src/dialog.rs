//! Windows legger fil-dialogene der det selv vil, i maksimert vindu gjerne øverst til venstre på skjermen.
//! `sentrer_neste` flytter dialogen som åpnes for vinduet, til midten av det.

#[cfg(windows)]
pub fn sentrer_neste(window: &tauri::Window) {
    use std::time::{Duration, Instant};

    let Ok(eier) = window.hwnd().map(|h| h.0 as isize) else {
        return;
    };
    std::thread::spawn(move || {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            if let Some(dialog) = win::finn_dialog(eier) {
                // Dialogen kan endre størrelse mens den åpnes, så hold den på plass til den har stått litt.
                let mut synlig_fra: Option<Instant> = None;
                while win::finnes(dialog) && synlig_fra.is_none_or(|t| t.elapsed() < Duration::from_millis(300)) {
                    win::sentrer(dialog, eier);
                    if synlig_fra.is_none() && win::synlig(dialog) {
                        synlig_fra = Some(Instant::now());
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
}

#[cfg(not(windows))]
pub fn sentrer_neste(_window: &tauri::Window) {}

#[cfg(windows)]
mod win {
    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        v: i32,
        t: i32,
        h: i32,
        b: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowExW(forelder: isize, etter: isize, klasse: *const u16, tittel: *const u16) -> isize;
        fn GetWindow(vindu: isize, hva: u32) -> isize;
        fn GetWindowRect(vindu: isize, rekt: *mut Rect) -> i32;
        fn SetWindowPos(vindu: isize, etter: isize, x: i32, y: i32, b: i32, h: i32, flagg: u32) -> i32;
        fn IsWindow(vindu: isize) -> i32;
        fn IsWindowVisible(vindu: isize) -> i32;
    }

    const GW_OWNER: u32 = 4;
    const SWP_NOSIZE_NOZORDER_NOACTIVATE: u32 = 0x0001 | 0x0004 | 0x0010;

    pub fn finn_dialog(eier: isize) -> Option<isize> {
        let klasse: Vec<u16> = "#32770\0".encode_utf16().collect();
        let mut vindu = 0;
        loop {
            // SAFETY: klassenavnet er nullterminert, og håndtakene sjekkes av Windows.
            vindu = unsafe { FindWindowExW(0, vindu, klasse.as_ptr(), std::ptr::null()) };
            if vindu == 0 {
                return None;
            }
            if unsafe { GetWindow(vindu, GW_OWNER) } == eier {
                return Some(vindu);
            }
        }
    }

    pub fn finnes(vindu: isize) -> bool {
        unsafe { IsWindow(vindu) != 0 }
    }

    pub fn synlig(vindu: isize) -> bool {
        unsafe { IsWindowVisible(vindu) != 0 }
    }

    pub fn sentrer(vindu: isize, eier: isize) {
        let (mut d, mut e) = (Rect::default(), Rect::default());
        // SAFETY: begge rektanglene lever gjennom kallene.
        unsafe {
            if GetWindowRect(vindu, &mut d) == 0 || GetWindowRect(eier, &mut e) == 0 {
                return;
            }
            let x = e.v + ((e.h - e.v) - (d.h - d.v)) / 2;
            let y = e.t + (((e.b - e.t) - (d.b - d.t)) / 2).max(0);
            if (x, y) != (d.v, d.t) {
                SetWindowPos(vindu, 0, x, y, 0, 0, SWP_NOSIZE_NOZORDER_NOACTIVATE);
            }
        }
    }
}
