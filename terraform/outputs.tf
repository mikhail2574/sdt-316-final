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
  description = "URL to open the frontend after kubectl port-forward or NodePort"
  value       = "http://localhost:30080"
}

output "api_url" {
  description = "URL for the API gateway"
  value       = "http://localhost:30000"
}
