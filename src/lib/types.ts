/**
 * SSH execution options
 */
export interface SSHOptions {
  host: string;
  user: string;
  agentForward?: boolean;
  quiet?: boolean;
  batchMode?: boolean;
  connectTimeout?: number;
  additionalOpts?: string[];
}

/**
 * SSH command result
 */
export interface SSHResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  success: boolean;
}

/**
 * Docker Compose service types
 */
export type ServiceType = "bun" | "mysql" | "umami";

/**
 * Docker Compose service configuration
 */
export interface ComposeService {
  alias: string;
  type: ServiceType;
  projectName: string;
}

/**
 * Docker Compose project information
 */
export interface ComposeProject {
  name: string;
  directory: string;
  composeFile: string;
}

/**
 * Docker Compose configuration structure
 */
export interface DockerComposeConfig {
  version?: string;
  services?: Record<string, DockerComposeService>;
  networks?: Record<string, DockerComposeNetwork>;
  volumes?: Record<string, DockerComposeVolume>;
}

/**
 * Docker Compose service configuration
 */
export interface DockerComposeService {
  image?: string;
  container_name?: string;
  user?: string;
  userns_mode?: string;
  init?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  working_dir?: string;
  volumes?: string[];
  command?: string | string[];
  depends_on?: Record<string, { condition: string }>;
  networks?: string[];
  restart?: string;
  environment?: Record<string, string> | string[];
  ports?: string[];
  healthcheck?: {
    test: string[];
    interval?: string;
    timeout?: string;
    retries?: number;
  };
}

/**
 * Docker Compose network configuration
 */
export interface DockerComposeNetwork {
  name?: string;
  external?: boolean;
}

/**
 * Docker Compose volume configuration
 */
export interface DockerComposeVolume {
  // Named volumes are typically empty objects
}
