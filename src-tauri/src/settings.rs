use crate::models::AppSettings;
use std::path::Path;

fn clamp_settings(mut settings: AppSettings) -> AppSettings {
    settings.split_pct = settings.split_pct.clamp(40, 82);
    settings
}

pub fn load_settings(path: &Path) -> AppSettings {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return AppSettings::default();
    };
    let Ok(parsed) = serde_json::from_str::<AppSettings>(&raw) else {
        return AppSettings::default();
    };
    clamp_settings(parsed)
}

pub fn save_settings(path: &Path, settings: &AppSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create settings directory: {e}"))?;
        }
    }

    let normalized = clamp_settings(settings.clone());
    let json = serde_json::to_string_pretty(&normalized)
        .map_err(|e| format!("failed to serialize settings: {e}"))?;

    let tmp_path = path.with_file_name(format!("settings.{}.json.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp_path, json.as_bytes())
        .map_err(|e| format!("failed to write temp settings file: {e}"))?;

    if let Err(err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("failed to commit settings file: {err}"));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_settings_path() -> std::path::PathBuf {
        std::env::temp_dir()
            .join(format!("ddpai_settings_test_{}", Uuid::new_v4()))
            .join("settings.json")
    }

    #[test]
    fn test_settings_roundtrip_and_default_fallback() {
        let path = temp_settings_path();

        // Missing file returns default (split_pct == 68).
        let default_loaded = load_settings(&path);
        assert_eq!(default_loaded, AppSettings::default());
        assert_eq!(default_loaded.split_pct, 68);

        // Save custom settings and reload verbatim.
        let custom = AppSettings {
            layout: "cinema".to_string(),
            split_pct: 74,
            pip_pos: "tl".to_string(),
            car_style: "suv".to_string(),
            lighting_mood: "night".to_string(),
            camera_mode: "arcade".to_string(),
            tilt_shift_enabled: false,
            bump_threshold_g: 0.42,
            last_dcim_root: Some(r"D:\DCIM".to_string()),
            map_quality: "lite".to_string(),
            stream_quality: "source".to_string(),
        };
        save_settings(&path, &custom).expect("save custom settings");
        let reloaded = load_settings(&path);
        assert_eq!(reloaded, custom);

        // Out-of-bounds split_pct is clamped on save and on load.
        let mut too_high = custom.clone();
        too_high.split_pct = 95;
        save_settings(&path, &too_high).expect("save high split_pct");
        assert_eq!(load_settings(&path).split_pct, 82);

        std::fs::write(&path, r#"{"layout":"map","splitPct":12,"pipPos":"off","carStyle":"hatch","lightingMood":"day","cameraMode":"overview","tiltShiftEnabled":true,"bumpThresholdG":0.35,"lastDcimRoot":null}"#).unwrap();
        assert_eq!(load_settings(&path).split_pct, 40);

        // Corrupt JSON falls back to default.
        std::fs::write(&path, "{not valid json").unwrap();
        assert_eq!(load_settings(&path), AppSettings::default());

        if let Some(dir) = path.parent() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}
