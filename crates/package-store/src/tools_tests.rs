use super::*;
use sha2::Digest;
use sha2::Sha256;

#[test]
fn catalog_is_platform_bound_and_no_list_or_resolve_installs_tools() {
    let home = tempfile::tempdir().unwrap();
    let tag = CATALOG.tag.strip_prefix('v').unwrap();
    assert_eq!(tag.split('.').count(), 3);
    assert!(tag.split('.').all(|part| part.parse::<u32>().is_ok()));
    for releases in CATALOG.targets.values() {
        for (name, release) in releases {
            assert!(matches!(name.as_str(), "python" | "node"));
            assert!((1..=MAX_BUNDLE_BYTES).contains(&release.size));
            assert!(crate::store::is_sha256(&release.sha256));
        }
    }
    for name in ["python", "node", "../other"] {
        if let Some(tool) = Tool::for_host(home.path(), name) {
            assert_eq!(tool.status(false).state, State::Missing);
        }
        assert!(resolve(home.path(), name).is_err());
    }
    assert!(!home.path().join("capabilities").exists());
}

fn archive(tool: &mut Tool) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
    for name in [tool.entry, "lib/fixture.py"] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"abc").unwrap();
    }
    let bytes = zip.finish().unwrap().into_inner();
    tool.release.size = bytes.len() as u64;
    tool.release.sha256 = format!("{:x}", Sha256::digest(&bytes));
    bytes
}

struct Client(Vec<u8>);

impl HttpClient for Client {
    fn send_async<'a>(
        &'a self,
        request: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            match sink {
                Some(sink) => {
                    assert_eq!(
                        request.url(),
                        format!(
                            "{RELEASES_URL}/download/{}/ash-python-{}.zip",
                            CATALOG.tag,
                            target()
                        )
                    );
                    for chunk in self.0.chunks(7) {
                        sink.emit(chunk)?;
                    }
                    Ok(ash_http_client::HttpResponse::new(
                        200,
                        Vec::new(),
                        Vec::new(),
                    ))
                }
                None => {
                    panic!("tool repair must stream the response");
                }
            }
        })
    }
}

#[test]
fn bundled_tools_prepare_once_and_respect_disable_even_before_first_use() {
    let home = tempfile::tempdir().unwrap();
    let Some(mut tool) = Tool::for_host(home.path(), "python") else {
        return;
    };
    let bytes = archive(&mut tool);
    let directory = tempfile::tempdir().unwrap();
    let input = directory.path().join(&tool.release.sha256);
    tool.bundled = Some(directory.path().to_owned());
    assert_eq!(tool.status(true).state, State::Damaged);
    fs::write(&input, &bytes).unwrap();
    assert_eq!(tool.status(true).state, State::Bundled);
    assert!(!tool.root.exists());
    tool.set_enabled(false).unwrap();
    assert!(tool.prepare_bundled().is_err());
    assert_eq!(tool.status(true).state, State::Disabled);
    assert!(tool.selected().unwrap().is_none());
    tool.set_enabled(true).unwrap();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| tool.prepare_bundled().unwrap());
        }
    });
    assert_eq!(tool.selected().unwrap().unwrap().sequence, 1);
    fs::remove_file(&input).unwrap();
    tool.prepare_bundled().unwrap();
    assert_eq!(tool.status(true).state, State::Ready);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repair_verifies_bytes_and_preserves_disabled_state_and_live_leases() {
    let home = tempfile::tempdir().unwrap();
    let Some(mut tool) = Tool::for_host(home.path(), "python") else {
        return;
    };
    let client = Client(archive(&mut tool));
    tool.reinstall(&client).await.unwrap();
    let path = tool.selected().unwrap().unwrap().package_root;
    tool.set_enabled(false).unwrap();
    tool.reinstall(&client).await.unwrap();
    assert_eq!(tool.status(true).state, State::Disabled);
    tool.set_enabled(true).unwrap();
    for length in [client.0.len() - 1, client.0.len(), client.0.len() + 1] {
        assert!(tool.reinstall(&Client(vec![0; length])).await.is_err());
    }
    assert_eq!(tool.status(true).state, State::Ready);
    let lease = PackageLease::acquire(&path).unwrap();
    fs::write(path.join("lib/fixture.py"), b"changed").unwrap();
    assert_eq!(tool.status(true).state, State::Damaged);
    assert!(tool.reinstall(&client).await.is_err());
    drop(lease);
    tool.reinstall(&client).await.unwrap();
    assert_eq!(tool.status(true).state, State::Ready);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repair_replaces_a_corrupt_selection_only_after_verifying_new_inputs() {
    let home = tempfile::tempdir().unwrap();
    let Some(mut tool) = Tool::for_host(home.path(), "python") else {
        return;
    };
    let client = Client(archive(&mut tool));
    tool.reinstall(&client).await.unwrap();
    let selection = tool.root.join("store/manifests/00000000000000000001.json");
    fs::write(&selection, b"invalid").unwrap();
    assert_eq!(tool.status(false).state, State::Damaged);
    assert!(tool.reinstall(&Client(vec![])).await.is_err());
    assert_eq!(fs::read(&selection).unwrap(), b"invalid");
    tool.reinstall(&client).await.unwrap();
    assert_eq!(tool.selected().unwrap().unwrap().sequence, 2);
    assert_eq!(tool.status(true).state, State::Ready);
}

#[test]
fn archive_members_must_stay_inside_staging() {
    for path in [
        "../escape",
        "/absolute",
        "dir/../escape",
        "C:/drive",
        r"a\b",
        "a//b",
    ] {
        let mut zip = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        zip.start_file(path, zip::write::SimpleFileOptions::default())
            .unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let dir = tempfile::tempdir().unwrap();
        assert!(
            extract(io::Cursor::new(bytes), dir.path()).is_err(),
            "{path}"
        );
    }
}

#[test]
#[ignore = "requires desktop inputs in ASH_TEST_ARCHIVES, named by SHA-256"]
fn real_interpreters() {
    let archives = PathBuf::from(std::env::var_os("ASH_TEST_ARCHIVES").unwrap());
    let home = tempfile::tempdir().unwrap();
    for name in ["node", "python"] {
        let Some(mut tool) = Tool::for_host(home.path(), name) else {
            continue;
        };
        tool.bundled = Some(archives.clone());
        assert_eq!(tool.status(true).state, State::Bundled);
        tool.prepare_bundled().unwrap();
        let installing = tool.lock().unwrap();
        assert!(resolve(home.path(), name).is_err());
        drop(installing);
        let interpreter = resolve(home.path(), name).unwrap();
        let mut command = std::process::Command::new(&interpreter.path);
        command
            .current_dir(home.path())
            .env_clear()
            .env("MPLCONFIGDIR", home.path());
        let code = if name == "node" {
            command.arg("-e");
            "console.log(process.versions.node)"
        } else {
            command.args(["-I", "-B", "-c"]);
            r#"import csv, sqlite3, ssl, json, platform, zipfile, importlib.util
import docx, pptx, openpyxl, xlsxwriter, pypdf, pypdfium2, reportlab, PIL, numpy, pandas
assert importlib.util.find_spec('pip') is None
assert pandas.Series([20, 22]).sum() == 42
if importlib.util.find_spec('scipy'):
    import scipy.stats, matplotlib.pyplot as plot, duckdb
    assert duckdb.sql('select 42').fetchall()[0][0] == 42
    plot.plot([1, 2]); plot.savefig('test.png')
if importlib.util.find_spec('pyarrow'):
    import pyarrow
    pandas.DataFrame({'n':[42]}).to_parquet('data.parquet')
    assert pandas.read_parquet('data.parquet').n.sum() == 42
print(platform.python_version())"#
        };
        let out = command.arg(code).output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&out.stdout).trim(),
            tool.release.version
        );
        assert_eq!(tool.status(true).state, State::Ready);
        let path = tool.selected().unwrap().unwrap().package_root;
        assert!(PackageLease::try_exclusive(&path).unwrap().is_none());
        tool.set_enabled(false).unwrap();
        assert!(resolve(home.path(), name).is_err());
        drop(interpreter);
        assert!(PackageLease::try_exclusive(&path).unwrap().is_some());
    }
}
