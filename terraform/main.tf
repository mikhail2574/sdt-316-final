# AbsolvID — Terraform for local kind cluster
# Track: Local (kind on developer machine)
#
# What this provisions:
#   - kind cluster (via local-exec)
#   - Kubernetes namespace, ConfigMap, Secrets (via kubernetes provider)
#   - PersistentVolumeClaims
#
# Prerequisites: kind, kubectl installed locally.
# Usage:
#   terraform init
#   terraform plan
#   terraform apply

terraform {
  required_version = ">= 1.6"
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.30"
    }
    null = {
      source  = "hashicorp/null"
      version = "~> 3.2"
    }
    local = {
      source  = "hashicorp/local"
      version = "~> 2.5"
    }
  }
}

# ── kind cluster ──────────────────────────────────────────────────────────
resource "null_resource" "kind_cluster" {
  # destroy-time provisioners may only reference self, so the name is kept in triggers
  triggers = {
    cluster_name = var.cluster_name
  }

  # single commands with no shell pipes, so this runs under cmd.exe (Windows) and sh (Linux/macOS)
  provisioner "local-exec" {
    command = "kind create cluster --name ${var.cluster_name} --config ${path.module}/kind-config.yaml --wait 180s"
  }

  provisioner "local-exec" {
    when    = destroy
    command = "kind delete cluster --name ${self.triggers.cluster_name}"
  }
}

resource "null_resource" "kubeconfig_update" {
  depends_on = [null_resource.kind_cluster]
  provisioner "local-exec" {
    command = "kind export kubeconfig --name ${var.cluster_name}"
  }
}

# ── kubernetes provider ───────────────────────────────────────────────────
provider "kubernetes" {
  config_path    = "~/.kube/config"
  config_context = "kind-${var.cluster_name}"
}

# ── namespace ─────────────────────────────────────────────────────────────
resource "kubernetes_namespace" "absolvid" {
  depends_on = [null_resource.kubeconfig_update]

  metadata {
    name = var.namespace
    labels = {
      "app.kubernetes.io/managed-by" = "terraform"
      "environment"                  = var.environment
    }
  }
}

# ── configmap ─────────────────────────────────────────────────────────────
resource "kubernetes_config_map" "app_config" {
  depends_on = [kubernetes_namespace.absolvid]

  metadata {
    name      = "absolvid-config"
    namespace = var.namespace
  }

  data = {
    KAFKA_BROKERS        = "kafka:9092"
    KAFKA_SEGMENTS_TOPIC = "stream-segments"
    KAFKA_REQUESTS_TOPIC = "archive-requests"
    KAFKA_UPDATES_TOPIC  = "job-updates"
    KAFKA_GROUP_ID       = "archive-workers"
    POSTGRES_HOST        = "postgres"
    POSTGRES_DATABASE    = "absolvid"
    POSTGRES_USER        = "absolvid"
    POSTGRES_PORT        = "5432"
    STORAGE_TYPE         = "local"
    LOCAL_SEGMENTS_PATH  = "/data/segments"
    LOCAL_ARCHIVE_PATH   = "/data/archive"
    WORK_DIR             = "/tmp/archive-work"
    SEGMENT_INTERVAL_MS  = tostring(var.segment_interval_ms)
    SEGMENT_DURATION_S   = tostring(var.segment_duration_s)
    FFMPEG_CMD           = "ffmpeg"
    K8S_NAMESPACE        = var.namespace
  }
}

# ── secret ────────────────────────────────────────────────────────────────
resource "kubernetes_secret" "app_secrets" {
  depends_on = [kubernetes_namespace.absolvid]

  metadata {
    name      = "absolvid-secrets"
    namespace = var.namespace
  }

  type = "Opaque"

  data = {
    POSTGRES_PASSWORD = var.postgres_password
    S3_ACCESS_KEY     = var.minio_access_key
    S3_SECRET_KEY     = var.minio_secret_key
  }
}

# ── shared volumes (ReadWriteMany) ────────────────────────────────────────
# kind's default provisioner only supports ReadWriteOnce. Segments and archive
# files must be visible to pods on both worker nodes, so these are static PVs
# on /mnt/absolvid, which kind-config.yaml mounts from one host folder into
# every worker node.
resource "kubernetes_persistent_volume" "shared" {
  for_each   = local.shared_volumes
  depends_on = [null_resource.kubeconfig_update]

  metadata {
    name = "absolvid-${each.key}"
  }
  spec {
    capacity                         = { storage = each.value }
    access_modes                     = ["ReadWriteMany"]
    persistent_volume_reclaim_policy = "Retain"
    storage_class_name               = "absolvid-shared"
    persistent_volume_source {
      host_path {
        path = "/mnt/absolvid/${each.key}"
        type = "DirectoryOrCreate"
      }
    }
  }
}

resource "kubernetes_persistent_volume_claim" "shared" {
  for_each   = local.shared_volumes
  depends_on = [kubernetes_namespace.absolvid]

  metadata {
    name      = "${each.key}-pvc"
    namespace = var.namespace
  }
  spec {
    access_modes       = ["ReadWriteMany"]
    storage_class_name = "absolvid-shared"
    volume_name        = kubernetes_persistent_volume.shared[each.key].metadata[0].name
    resources {
      requests = { storage = each.value }
    }
  }
}

locals {
  shared_volumes = {
    segments = "2Gi"
    archive  = "5Gi"
  }
}

# ── postgres volume (ReadWriteOnce, dynamic) ──────────────────────────────

resource "kubernetes_persistent_volume_claim" "postgres" {
  depends_on = [kubernetes_namespace.absolvid]

  metadata {
    name      = "postgres-pvc"
    namespace = var.namespace
  }
  spec {
    access_modes = ["ReadWriteOnce"]
    resources {
      requests = { storage = "2Gi" }
    }
    storage_class_name = var.storage_class
  }
  wait_until_bound = false
}
