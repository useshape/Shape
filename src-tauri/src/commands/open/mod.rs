use crate::core::error::AppError;

/// http(s), mailto, and tel only. Quotes and control characters are rejected so
/// a link cannot smuggle a second command into a shell opener.
pub fn external_url_allowed(url: &str) -> bool {
    let url = url.trim();
    if url.is_empty() || url.chars().any(|c| c.is_control() || c == '"') {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    if rest.is_empty() {
        return false;
    }
    let scheme = scheme.to_ascii_lowercase();
    match scheme.as_str() {
        "mailto" | "tel" => true,
        "http" | "https" => rest.starts_with("//"),
        _ => false,
    }
}

pub fn open_url_external(url: String) -> Result<(), AppError> {
    let url = url.trim();
    if !external_url_allowed(url) {
        return Err(AppError::Message(
            "Only http, https, mailto, and tel links can be opened.".into(),
        ));
    }
    #[cfg(target_os = "windows")]
    {
    // ShellExecuteW opens the link. It does not parse the URL as a shell command.
        open_with_shell(url)?;
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map_err(AppError::Io)?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open")
        .arg(&url)
        .spawn()
        .map_err(AppError::Io)?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_with_shell(url: &str) -> Result<(), AppError> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value).encode_wide().chain(std::iter::once(0)).collect()
    }

    let file = wide(url);
    let verb = wide("open");
    let code = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if (code as isize) <= 32 {
        return Err(AppError::Message("Could not open the link.".into()));
    }
    Ok(())
}

/// Best-effort pin: Start Menu shortcut plus TaskBar Quick Launch shortcut.
pub fn pin_to_taskbar() -> Result<(), AppError> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let exe = std::env::current_exe().map_err(AppError::Io)?;
        let exe_str = exe.to_string_lossy().replace('\'', "''");
        let script = format!(
            "$exe = '{exe_str}'; \
             $shell = New-Object -ComObject WScript.Shell; \
             $start = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\Shape.lnk'; \
             $s = $shell.CreateShortcut($start); $s.TargetPath = $exe; $s.WorkingDirectory = (Split-Path $exe); $s.Save(); \
             $pinDir = Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'; \
             New-Item -ItemType Directory -Force -Path $pinDir | Out-Null; \
             $pin = Join-Path $pinDir 'Shape.lnk'; \
             $p = $shell.CreateShortcut($pin); $p.TargetPath = $exe; $p.WorkingDirectory = (Split-Path $exe); $p.Save();"
        );
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(AppError::Io)?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn oauth_query_stays_an_allowed_link() {
        let url = "https://example.com/oauth/authorize?redirect_uri=shape://x&state=abc&scope=openid&code_challenge=xyz&code_challenge_method=S256";
        assert!(url.contains("&state=abc"));
        assert!(super::external_url_allowed(url));
        assert!(!super::external_url_allowed(&format!("{url}\ncalc.exe")));
    }

    #[test]
    fn rejects_links_that_would_escape_the_shell_or_the_browser() {
        assert!(super::external_url_allowed("https://example.com/a&b=1"));
        assert!(super::external_url_allowed("HTTPS://Example.com/path"));
        assert!(super::external_url_allowed("mailto:dev@example.com"));
        assert!(super::external_url_allowed("tel:+441234567890"));
        assert!(!super::external_url_allowed("https://example.com/\ncalc.exe"));
        assert!(!super::external_url_allowed("https://example.com/\"&calc"));
        assert!(!super::external_url_allowed("javascript:alert(1)"));
        assert!(!super::external_url_allowed("file:///C:/Windows/win.ini"));
        assert!(!super::external_url_allowed(""));
    }
}
