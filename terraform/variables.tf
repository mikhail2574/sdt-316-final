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

variable "segment_duration_s" {
  description = "Length of one live HLS segment in seconds"
  type        = number
  default     = 4
}

variable "archive_window_s" {
  description = "How many seconds of recent footage one archive request saves"
  type        = number
  default     = 60
}

variable "postgres_password" {
  description = "PostgreSQL password (override with TF_VAR_postgres_password outside local demos)"
  type        = string
  sensitive   = true
  default     = "absolvid"
}
