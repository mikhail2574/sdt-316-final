output "cluster_name" {
  description = "kind cluster name"
  value       = var.cluster_name
}

output "namespace" {
  description = "Kubernetes namespace"
  value       = kubernetes_namespace.absolvid.metadata[0].name
}

output "kubeconfig_context" {
  description = "kubectl context to use"
  value       = "kind-${var.cluster_name}"
}

output "frontend_url" {
  description = "UI, published by kind-config.yaml (host 8080 -> NodePort 30080)"
  value       = "http://localhost:8080"
}
