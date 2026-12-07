import { http } from '@kit.NetworkKit';

export interface Scene {
  festival: string;
  recipient: string;
  budget: number;
}

export interface ResearchJob {
  id: string;
  scene: Scene;
  status: string;
  message: string;
}

export interface JobList {
  jobs: ResearchJob[];
}

interface ApiError {
  message: string;
}

interface ApiFailure {
  error: ApiError;
}

export interface Evidence {
  title: string;
  url: string;
  quote: string;
  where: string;
}

export interface Candidate {
  name: string;
  reason: string;
  score: number;
  sourceCount: number;
  evidenceInsufficient: boolean;
  budgetStatus: string;
  prices: number[];
  needs: string[];
  scenarios: string[];
  pains: string[];
  evidence: Evidence[];
  skus?: Candidate[];
  skuCoverage?: Coverage;
}

export interface Coverage {
  read: number;
  selected: number;
  commentsRead: number;
  uniqueFound: number;
}

export interface ResearchReport {
  coverage: Coverage;
  candidates: Candidate[];
  method: string;
  limitation: string;
}

export function serviceAddress(value: string): string {
  const address = value.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?$/.test(address)) {
    throw new Error('请输入电脑服务地址，例如 http://192.168.1.8:3210。');
  }
  return address;
}

export class ResearchApi {
  private address: string;
  private token: string;

  constructor(address: string, token: string) {
    this.address = serviceAddress(address);
    this.token = token.trim();
  }

  async request<T>(path: string, method: http.RequestMethod = http.RequestMethod.GET, data: string = ''): Promise<T> {
    const request = http.createHttp();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    try {
      let response: http.HttpResponse;
      try {
        response = await request.request(`${this.address}${path}`, {
          method: method,
          header: headers,
          extraData: data,
          expectDataType: http.HttpDataType.STRING,
          usingCache: false,
          connectTimeout: 4000,
          readTimeout: 8000
        });
      } catch {
        throw new Error('连接电脑服务失败，请检查服务地址和 Wi-Fi。');
      }
      const body = response.result as string;
      if (response.responseCode < 200 || response.responseCode >= 300) {
        let message = `电脑服务返回 HTTP ${response.responseCode}。`;
        try {
          const failure = JSON.parse(body) as ApiFailure;
          message = failure.error.message;
        } catch {
        }
        throw new Error(message);
      }
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new Error('电脑服务返回的内容无法读取。');
      }
    } finally {
      request.destroy();
    }
  }

  list(): Promise<JobList> {
    return this.request<JobList>('/api/jobs');
  }

  submit(scene: Scene): Promise<ResearchJob> {
    return this.request<ResearchJob>('/api/jobs', http.RequestMethod.POST, JSON.stringify(scene));
  }

  get(id: string): Promise<ResearchJob> {
    return this.request<ResearchJob>(`/api/jobs/${id}`);
  }

  report(id: string): Promise<ResearchReport> {
    return this.request<ResearchReport>(`/api/jobs/${id}/report`);
  }

  retry(id: string): Promise<ResearchJob> {
    return this.request<ResearchJob>(`/api/jobs/${id}/retry`, http.RequestMethod.POST);
  }
}
