variable "cluster_name" {
  description = "Name of the kind cluster"
  type        = string
  default     = "absolvid"
}

variable "namespace" {
  description = "Kubernetes namespace for all AbsolvID resources"
  type        = string
  default     = "absolvid"
}

variable "environment" {
  description = "Deployment environment label"
  type        = string
  default     = "local"
}

variable "storage_class" {
  description = "StorageClass for the PostgreSQL PVC (use 'standard' for kind, 'local-path' for minikube)"
  type        = string
  default     = "standard"
}

variable "segment_interval_ms" {
  description = "How often the simulator generates a new segment (ms)"
  type        = number
  default     = 30000
}

variable "segment_duration_s" {
  description = "Duration of each simulated segment in seconds"
  type        = number
  default     = 5
}

variable "postgres_password" {
  description = "PostgreSQL password"
  type        = string
  sensitive   = true
  default     = "absolvid"
}

variable "minio_access_key" {
  description = "MinIO access key"
  type        = string
  sensitive   = true
  default     = "minioadmin"
}

variable "minio_secret_key" {
  description = "MinIO secret key"
  type        = string
  sensitive   = true
  default     = "minioadmin123"
}
