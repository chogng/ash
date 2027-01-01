use std::num::NonZeroU64;
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionHostSupervisor;
use ash_external_ext::ExtensionInvocation;
use ash_external_ext::HostErrorCode;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;

fn invocation(payload: Value) -> ExtensionInvocation {
    ExtensionInvocation {
        registration_id: "media.motion.v1".into(),
        operation: "receiveData".into(),
        payload,
        deadline_unix_millis: NonZeroU64::new(
            (SystemTime::now().duration_since(UNIX_EPOCH).unwrap() + Duration::from_secs(20))
                .as_millis() as u64,
        )
        .unwrap(),
    }
}

#[tokio::test]
async fn native_still_jobs_isolate_channels_and_preserve_transparency_and_crop() {
    let host = ExtensionHostSupervisor::start_product_resource(
        Path::new(env!("CARGO_BIN_EXE_ash-media-processing")),
        "ash.media-processing",
        1024 * 1024,
    )
    .await
    .unwrap();
    let invoke = |request| {
        let mut call = invocation(request);
        call.registration_id = "media.still.v1".into();
        host.invoke(call)
    };
    for (format, missing) in [("png", false), ("jpeg", false), ("png", true)] {
        let started = invoke(json!({"type":"begin"})).await.unwrap().payload;
        let job = &started["job"];
        assert!(
            host.invoke(invocation(
                json!({"type":"append","job":job,"name":"scene","offset":0,"size":2,"data":"e30="})
            ))
            .await
            .is_err()
        );
        let root = json!({"kind":"group","id":"","width":32,"height":24,"x":0,"y":0,"rotation":0,"contentWidth":32,"contentHeight":24,
            "children":[{"id":"layer","kind":"rectangle","x":-4,"y":3,"width":16,"height":10,"rotation":90,"fill":"#00ff00"}]});
        let images = if missing {
            json!([{"id":"unknown","sha256":"a".repeat(64)}])
        } else {
            json!([])
        };
        let scene=json!({"version":1,"width":64,"height":48,"source":{"type":"drawing","format":format,"root":root,"viewWidth":32,"viewHeight":24,"images":images}}).to_string();
        for (i, part) in scene.as_bytes().chunks(96).enumerate() {
            invoke(json!({"type":"append","job":job,"name":"scene","offset":i*96,"size":scene.len(),"data":STANDARD.encode(part)})).await.unwrap();
        }
        invoke(json!({"type":"render","job":job})).await.unwrap();
        let result = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let p = invoke(json!({"type":"poll","job":job}))
                    .await
                    .unwrap()
                    .payload;
                if p["type"] != "progress" {
                    break p;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .unwrap();
        if missing {
            assert_eq!(result["type"], "failed");
        } else {
            assert_eq!(result["type"], "output", "{result}");
            let bytes = invoke(json!({"type":"read","job":job,"offset":0}))
                .await
                .unwrap()
                .payload;
            let data = STANDARD.decode(bytes["data"].as_str().unwrap()).unwrap();
            assert_eq!(result["size"], data.len());
            let image = image::load_from_memory(&data).unwrap().to_rgba8();
            assert_eq!(image.dimensions(), (64, 48));
            assert!(image.get_pixel(6, 16).0[1] > 240);
            assert!(image.get_pixel(6, 16).0[0] < 15);
            if format == "png" {
                assert_eq!(image.get_pixel(50, 40).0, [0, 0, 0, 0]);
                assert_eq!(image.get_pixel(0, 16).0, [0, 255, 0, 255]);
            } else {
                assert_eq!(image.get_pixel(50, 40).0, [255; 4]);
            }
        }
        invoke(json!({"type":"release","job":job})).await.unwrap();
        assert!(
            invoke(json!({"type":"read","job":job,"offset":0}))
                .await
                .is_err()
        );
    }
    host.shutdown().await.unwrap();
}

#[tokio::test]
async fn native_extension_renders_a_snapshot_and_releases_its_output() {
    let host = ExtensionHostSupervisor::start_product_resource(
        Path::new(env!("CARGO_BIN_EXE_ash-media-processing")),
        "ash.media-processing",
        1024 * 1024,
    )
    .await
    .unwrap();
    let invoke = |request| host.invoke(invocation(request));
    let result = invoke(json!({"type":"begin"})).await.unwrap().payload;
    let job = result["job"].as_str().unwrap();
    for name in ["../other", "output", "/tmp/clip", &"0".repeat(64)] {
        assert!(matches!(
            invoke(
                json!({"type":"append","job":job,"name":name,"data":"YQ==","offset":0,"size":1})
            )
            .await,
            Err(ExtensionHostError::HostRejected {
                code: HostErrorCode::InvalidRequest,
                ..
            })
        ));
    }
    let scene=json!({
        "settings":{"width":40,"height":20,"format":"png","sound":false,"duration":500},
        "images":[],"scenes":[{"frame":{"kind":"frame","id":"1","x":0,"y":0,"width":40,"height":20,"rotation":0,"fill":"#ff0000","children":[],"clip":true},
        "videos":[],"timing":{"duration":500}}]
    }).to_string();
    for (i, part) in scene.as_bytes().chunks(151).enumerate() {
        invoke(json!({"type":"append","job":job,"name":"scene","data":STANDARD.encode(part),"offset":i*151,"size":scene.len()})).await.unwrap();
    }
    invoke(json!({"type":"render","job":job})).await.unwrap();
    let size = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let result = invoke(json!({"type":"poll","job":job}))
                .await
                .unwrap()
                .payload;
            if result["type"] == "output" {
                break result["size"].as_u64().unwrap();
            }
            assert_eq!(result["type"], "progress", "{result}");
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let read = json!({"type":"read","job":job,"offset":0});
    let bytes = invoke(read.clone()).await.unwrap().payload;
    let data = STANDARD.decode(bytes["data"].as_str().unwrap()).unwrap();
    assert_eq!(data.len() as u64, size);
    let png = image::load_from_memory(&data).unwrap().to_rgba8();
    assert_eq!(png.dimensions(), (40, 20));
    assert_eq!(png.get_pixel(4, 4).0, [255, 0, 0, 255]);
    invoke(json!({"type":"release","job":job})).await.unwrap();
    assert!(invoke(read).await.is_err());
    host.shutdown().await.unwrap();
}

#[tokio::test]
#[ignore = "requires the checksum-verified product FFmpeg in ASH_TEST_FFMPEG"]
async fn encoded_video_and_audio_follow_retimed_cuts() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let ffmpeg = dir
        .path()
        .join(format!("ffmpeg{}", std::env::consts::EXE_SUFFIX));
    let plugin = dir.path().join(format!(
        "ash-media-processing{}",
        std::env::consts::EXE_SUFFIX
    ));
    std::fs::copy(std::env::var_os("ASH_TEST_FFMPEG").unwrap(), &ffmpeg)?;
    std::fs::copy(env!("CARGO_BIN_EXE_ash-media-processing"), &plugin)?;
    let source = dir.path().join("source.mp4");
    // A red/blue cut and a short, non-musical test pulse make timing observable.
    assert!(Command::new(&ffmpeg).args(["-v","error","-f","lavfi","-i",
        "color=red:s=96x54:r=30:d=0.5[a];color=blue:s=96x54:r=30:d=0.5[b];[a][b]concat=n=2:v=1:a=0",
        "-f","lavfi","-i","aevalsrc='if(between(t,0.65,0.75),0.5*sin(8000*t),0)':s=48000:d=1",
        "-c:v","libx264","-c:a","aac"]).arg(&source).status()?.success());
    let silent_path = dir.path().join("silent.mp4");
    assert!(
        Command::new(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&source)
            .args(["-an", "-c:v", "copy"])
            .arg(&silent_path)
            .status()?
            .success()
    );
    let silent = std::fs::read(silent_path)?;
    let silent_hash = format!("{:x}", Sha256::digest(&silent));
    let data = std::fs::read(&source)?;
    let digest = format!("{:x}", Sha256::digest(&data));
    let image = json!({"kind":"image","id":"video","x":0,"y":0,"rotation":0,"width":96,"height":54,
        "assetVersionId":"poster","crop":{"x":0,"y":0,"width":1,"height":1}});
    let frame = json!({"kind":"frame","id":"shot","x":0,"y":0,"width":96,"height":54,"fill":"#ffffff","rotation":0,"children":[image],"clip":true});
    let videos =
        json!([{"shapeId":"video","sha256":digest,"mediaType":"video/mp4","width":96,"height":54}]);
    let mut muted = videos.clone();
    muted[0]["sha256"] = json!(silent_hash);
    let first =
        json!({"frame":frame,"videos":muted,"timing":{"duration":500,"sourceDuration":500}});
    let second = json!({"frame":frame,"videos":videos,"timing":{"duration":1000,"sourceStart":500,"sourceDuration":500}});
    let host = ExtensionHostSupervisor::start_product_resource(
        &plugin,
        "ash.media-processing",
        512 * 1024,
    )
    .await?;
    let still = |input| {
        let mut request = invocation(input);
        request.registration_id = "media.still.v1".into();
        host.invoke(request)
    };
    let poster = json!({"version":1, "width":96, "height":54, "source":{
        "type":"videoPoster", "sha256":digest, "mediaType":"video/mp4"
    }})
    .to_string();
    let job = still(json!({"type":"begin"})).await?.payload["job"].clone();
    for (name, bytes) in [
        ("scene", poster.as_bytes()),
        (digest.as_str(), data.as_slice()),
    ] {
        still(json!({"type":"append", "job":job, "name":name, "data":STANDARD.encode(bytes), "offset":0, "size":bytes.len()})).await?;
    }
    still(json!({"type":"render", "job":job})).await?;
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let reply = still(json!({"type":"poll","job":job})).await?.payload;
            if reply["type"] == "output" {
                break;
            }
            assert_eq!(reply["type"], "progress", "{reply}");
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    let bytes = still(json!({"type":"read", "job":job, "offset":0}))
        .await?
        .payload;
    let decoded =
        image::load_from_memory(&STANDARD.decode(bytes["data"].as_str().unwrap())?)?.to_rgb8();
    assert_eq!(decoded.dimensions(), (96, 54));
    let [r, g, b] = decoded.get_pixel(24, 25).0;
    assert!(r > 235 && g < 20 && b < 20);
    still(json!({"type":"release", "job":job})).await?;
    let invoke = |input| host.invoke(invocation(input));
    for format in ["gif", "mp4", "png"] {
        let scene = if format == "png" {
            // The playhead can be beyond a short clip. Preview holds the last frame.
            json!({
                "settings":{"width":96,"height":54,"format":"png","duration":8000,"sound":false},
                "sourceTime":7500, "images":[],
                "scenes":[{"frame":frame,"videos":videos,"timing":{"duration":8000}}]
            })
        } else {
            json!({"settings":{"width":96,"height":54,"format":format,"duration":1500,"sound":format=="mp4"},
            "images":[],"scenes":[first,second]})
        }.to_string();
        let job = invoke(json!({"type":"begin"})).await?.payload["job"].clone();
        for (name, bytes) in [
            ("scene", scene.as_bytes()),
            (digest.as_str(), data.as_slice()),
            (silent_hash.as_str(), silent.as_slice()),
        ] {
            invoke(json!({"type":"append","job":job,"name":name,"data":STANDARD.encode(bytes),"offset":0,"size":bytes.len()})).await?;
        }
        invoke(json!({"type":"render","job":job})).await?;
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let result = invoke(json!({"type":"poll","job":job}))
                    .await
                    .unwrap()
                    .payload;
                if result["type"] == "output" {
                    break;
                }
                assert_eq!(result["type"], "progress", "{result}");
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        })
        .await?;
        let bytes = invoke(json!({"type":"read","job":job,"offset":0}))
            .await?
            .payload;
        let movie = dir.path().join(format!("film.{format}"));
        std::fs::write(&movie, STANDARD.decode(bytes["data"].as_str().unwrap())?)?;
        invoke(json!({"type":"release","job":job})).await?;
        if format == "png" {
            let pixel = image::open(movie)?.to_rgba8().get_pixel(20, 20).0;
            assert!(pixel[2] > 180 && pixel[0] < 60, "{pixel:?}");
            continue;
        }
        let decode = |args: &[&str]| {
            let out = Command::new(&ffmpeg)
                .args(["-v", "error", "-i"])
                .arg(&movie)
                .args(args)
                .arg("pipe:1")
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            out.stdout
        };
        let video = decode(&["-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24"]);
        assert!(video[0] > 180 && video[video.len() - 1] > 180);
        if format == "mp4" {
            assert_eq!(video.len() / 3, 45);
            let audio = decode(&["-ac", "1", "-ar", "48000", "-f", "s16le"]);
            let peak = |from: usize, to: usize| {
                audio[from * 96..to * 96]
                    .chunks_exact(2)
                    .map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs())
                    .max()
                    .unwrap()
            };
            assert!(peak(120, 650) < 900);
            assert!(peak(830, 965) > 4000);
            assert!(peak(1160, 1400) < 900);
        }
    }
    host.shutdown().await?;
    Ok(())
}
