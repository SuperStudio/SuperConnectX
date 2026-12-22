use super::skill::skill;
use super::token::fixed_token;
use super::*;

#[test]
fn fixed_credential_rotates_without_serializing_secret() {
    let entry =
        keyring::Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
    let token = fixed_token(&entry, false).unwrap();
    assert_eq!(token, fixed_token(&entry, false).unwrap());
    assert_ne!(token, fixed_token(&entry, true).unwrap());
    let settings: Settings =
        serde_json::from_str(r#"{"enabled":true,"accessMode":"full","port":32180}"#).unwrap();
    assert!(settings.refresh_token_on_restart && !settings.allowed("session_upload_file"));
    assert!(!serde_json::to_string(&settings).unwrap().contains(&token));
}

#[test]
fn skill_install_does_not_overwrite_custom_files() {
    let root = tempfile::tempdir().unwrap();
    let targets = skill(root.path(), false).unwrap();
    assert_eq!(targets.len(), 2);
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    assert_eq!(skill(root.path(), true).unwrap(), targets);
    assert_eq!(skill(root.path(), true).unwrap(), targets);
    let file = root
        .path()
        .join(".agents/skills/superconnectx-mcp/SKILL.md");
    std::fs::write(&file, "自定义").unwrap();
    assert!(skill(root.path(), true).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "自定义");
}
