//! What of a snapshot the public dashboard shows.
//!
//! The figures stay. What says where something is on the host goes: model paths,
//! and device names that hold an address or a host name. An engine's address
//! becomes its [`alias`], from which it can be worked out.
//!
//! Every struct changed here is taken apart field by field, without `..`. A
//! field added to one does not compile until it is decided here whether
//! visitors see it.

use crate::engines::{without_location, EngineSnapshot, EngineStatus, LoadedModel, ModelInfo};
use crate::metrics::{DiskMetrics, MetricsSnapshot, NetworkMetrics};

pub fn public(snapshot: MetricsSnapshot) -> MetricsSnapshot {
    let MetricsSnapshot {
        timestamp_ms,
        gpu,
        gpus,
        cpu,
        memory,
        disk,
        network,
        engines,
        gpu_events,
    } = snapshot;
    MetricsSnapshot {
        timestamp_ms,
        gpu,
        gpus,
        cpu,
        memory,
        disk: public_disk(disk),
        network: public_network(network),
        engines: engines.into_iter().map(public_engine).collect(),
        gpu_events,
    }
}

fn public_engine(engine: EngineSnapshot) -> EngineSnapshot {
    let EngineSnapshot {
        engine_type,
        endpoint,
        status,
        model,
        model_metadata_error,
        loaded_models,
        metric_groups,
        metrics_off,
        metrics_error,
        metrics,
        retained_since,
        sampled_at_ms,
        recent_requests,
        deployment_mode,
        gpu_indexes,
        pids: _,
        container_id: _,
    } = engine;
    EngineSnapshot {
        engine_type,
        endpoint: alias(&endpoint),
        status: match status {
            // The reason is a request's error, which can name the address.
            EngineStatus::Error(_) => EngineStatus::Error("details withheld".into()),
            status => status,
        },
        model: model.map(public_model),
        model_metadata_error,
        loaded_models: loaded_models
            .map(|models| models.into_iter().map(public_loaded_model).collect()),
        metric_groups,
        metrics_off,
        metrics_error,
        metrics,
        retained_since,
        sampled_at_ms,
        recent_requests,
        deployment_mode,
        gpu_indexes,
        pids: Vec::new(),
        container_id: None,
    }
}

/// What stands for an engine's address on the public dashboard: a hash of it
/// (FNV-1a, 32 bits). The public document stores the alias of a pinned engine,
/// so it must never change. That is why it is computed here rather than by a
/// hasher whose algorithm a new release may change.
///
/// It keeps the address off the page and out of the feed, and does not keep it
/// secret: someone who wants to can work out a LAN address and its port from it.
fn alias(endpoint: &str) -> String {
    let hash = endpoint.bytes().fold(0x811c_9dc5_u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    });
    format!("engine-{hash:08x}")
}

fn public_model(model: ModelInfo) -> ModelInfo {
    let ModelInfo {
        name,
        served_name,
        official_name,
        parameter_size,
        quantization,
        precision,
        tensor_type,
        model_type,
        pipeline_tag,
        hf_org,
        avatar_url,
        root: _,
    } = model;
    ModelInfo {
        name: without_location(&name),
        served_name: served_name.map(|name| without_location(&name)),
        official_name,
        parameter_size,
        quantization,
        precision,
        tensor_type,
        model_type,
        pipeline_tag,
        hf_org,
        avatar_url,
        root: None,
    }
}

fn public_loaded_model(model: LoadedModel) -> LoadedModel {
    let LoadedModel {
        name,
        official_name,
        parameter_size,
        quantization,
        size_bytes,
        vram_bytes,
        context_length,
        expires_at: _,
        hf_org,
        avatar_url,
    } = model;
    LoadedModel {
        name: without_location(&name),
        official_name,
        parameter_size,
        quantization,
        size_bytes,
        vram_bytes,
        context_length,
        // The engine writes it with the host's offset from UTC.
        expires_at: None,
        hf_org,
        avatar_url,
    }
}

/// The disk is named by what is mounted, which can be a host's share
/// (`user@nas:/models`) or an LVM volume named after the host
/// (`/dev/mapper/spark--vg-root`). Only a kernel device name is shown.
fn public_disk(disk: DiskMetrics) -> DiskMetrics {
    let DiskMetrics {
        name,
        read_bytes_per_sec,
        write_bytes_per_sec,
    } = disk;
    let is_device = |name: &str| {
        name.strip_prefix("/dev/")
            .unwrap_or(name)
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    };
    DiskMetrics {
        name: name.filter(|name| is_device(name)),
        read_bytes_per_sec,
        write_bytes_per_sec,
    }
}

/// An interface that systemd names after its hardware address
/// (`enx00e04c680001`) goes without a name.
fn public_network(network: NetworkMetrics) -> NetworkMetrics {
    let NetworkMetrics {
        name,
        rx_bytes_per_sec,
        tx_bytes_per_sec,
    } = network;
    let is_address = |name: &str| {
        name.split_once('x')
            .is_some_and(|(_, mac)| mac.len() == 12 && mac.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    NetworkMetrics {
        name: name.filter(|name| !is_address(name)),
        rx_bytes_per_sec,
        tx_bytes_per_sec,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Written out, because public documents hold aliases: an alias that
    /// changed would unpin the engines of every stored one.
    #[test]
    fn an_engines_alias_is_the_same_in_every_release() {
        assert_eq!(alias("http://127.0.0.1:8000"), "engine-9c136dfa");
        assert_eq!(alias("http://127.0.0.1:8001"), "engine-9d136f8d");
        // FNV-1a's published value for "foobar".
        assert_eq!(alias("foobar"), "engine-bf9cf968");
    }

    #[test]
    fn a_disk_is_named_only_by_its_kernel_device() {
        let shown = |name: &str| {
            public_disk(DiskMetrics {
                name: Some(name.into()),
                read_bytes_per_sec: 1,
                write_bytes_per_sec: 2,
            })
            .name
        };
        for device in ["/dev/nvme0n1p2", "nvme0n1", "/dev/dm-0", "overlay"] {
            assert_eq!(shown(device).as_deref(), Some(device));
        }
        for telling in [
            "/dev/mapper/spark--vg-root",
            "operator@nas:/models",
            "nas:/models",
            "//nas/models",
            "10.0.0.5:6789:/",
            "tank/home/operator",
        ] {
            assert_eq!(shown(telling), None, "{telling}");
        }
    }

    #[test]
    fn an_interface_named_after_its_hardware_address_has_no_name() {
        let shown = |name: &str| {
            public_network(NetworkMetrics {
                name: Some(name.into()),
                rx_bytes_per_sec: 1,
                tx_bytes_per_sec: 2,
            })
            .name
        };
        for name in ["eth0", "enP7s7", "wlP9s9", "enx0"] {
            assert_eq!(shown(name).as_deref(), Some(name));
        }
        assert_eq!(shown("enx00e04c680001"), None);
        assert_eq!(shown("wlx00E04C680001"), None);
    }
}
