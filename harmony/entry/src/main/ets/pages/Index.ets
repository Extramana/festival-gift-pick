import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { Candidate, Evidence, ResearchApi, ResearchJob, ResearchReport, Scene, serviceAddress } from '../data/ResearchApi';

const INK: string = '#20271F';
const MUTED: string = '#5D675C';
const GREEN: string = '#284B36';
const PAPER: string = '#FFFDF6';

@Entry
@Component
struct Index {
  @State address: string = '';
  @State token: string = '';
  @State festival: string = '';
  @State recipient: string = '';
  @State budget: string = '';
  @State jobs: ResearchJob[] = [];
  @State selected: ResearchJob | undefined = undefined;
  @State report: ResearchReport | undefined = undefined;
  @State connected: boolean = false;
  @State busy: boolean = false;
  @State problem: string = '';
  private api: ResearchApi | undefined = undefined;
  private settings: preferences.Preferences | undefined = undefined;
  private timer: number = -1;

  aboutToAppear(): void {
    this.restoreAddress();
  }

  aboutToDisappear(): void {
    this.stopWatching();
  }

  onPageShow(): void {
    if (this.api) {
      this.refresh();
      this.watch();
    }
  }

  onPageHide(): void {
    this.stopWatching();
  }

  private async restoreAddress(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      this.settings = await preferences.getPreferences(context, 'researchSettings');
      const saved = await this.settings.get('address', '');
      if (!this.address && typeof saved === 'string') this.address = saved;
    } catch {
    }
  }

  private statusLabel(status: string): string {
    switch (status) {
      case 'queued': return '排队中';
      case 'running': return '执行中';
      case 'completed': return '已完成';
      case 'failed': return '失败';
      default: return status;
    }
  }

  private budgetLabel(status: string): string {
    switch (status) {
      case 'within': return '样本金额在预算内';
      case 'mixed': return '部分样本超预算';
      case 'over': return '样本金额超预算';
      default: return '待核价';
    }
  }

  private watch(): void {
    this.stopWatching();
    this.timer = setInterval(() => this.refresh(), 3500);
  }

  private stopWatching(): void {
    if (this.timer >= 0) clearInterval(this.timer);
    this.timer = -1;
  }

  private async connect(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.problem = '';
    try {
      const normalized = serviceAddress(this.address);
      const api = new ResearchApi(normalized, this.token);
      const history = await api.list();
      this.api = api;
      this.jobs = history.jobs;
      this.selected = undefined;
      this.report = undefined;
      this.address = normalized;
      this.connected = true;
      this.watch();
      try {
        if (this.settings) {
          await this.settings.put('address', normalized);
          await this.settings.flush();
        }
      } catch {
      }
    } catch (error) {
      this.problem = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async refresh(): Promise<void> {
    const api = this.api;
    if (!api || this.busy) return;
    this.busy = true;
    try {
      this.jobs = (await api.list()).jobs;
      this.connected = true;
      if (this.selected?.status === 'queued' || this.selected?.status === 'running') {
        await this.loadJob(api, this.selected.id);
      }
    } catch (error) {
      this.connected = false;
      this.problem = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async loadJob(api: ResearchApi, id: string): Promise<void> {
    this.selected = await api.get(id);
    this.report = this.selected.status === 'completed' ? await api.report(id) : undefined;
  }

  private async openJob(id: string): Promise<void> {
    const api = this.api;
    if (!api || this.busy) return;
    this.busy = true;
    this.problem = '';
    try {
      await this.loadJob(api, id);
    } catch (error) {
      this.problem = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async send(retryId: string = ''): Promise<void> {
    const api = this.api;
    if (!api || this.busy) return;
    const scene: Scene = { festival: this.festival.trim(), recipient: this.recipient.trim(), budget: Number(this.budget) };
    if (!retryId && (!scene.festival || !scene.recipient || !Number.isInteger(scene.budget) ||
      scene.budget < 1 || scene.budget > 100000)) {
      this.problem = '请填写节日和送礼对象，预算为 1 到 100000 元的整数。';
      return;
    }
    this.problem = '';
    this.busy = true;
    try {
      this.selected = retryId ? await api.retry(retryId) : await api.submit(scene);
      this.report = undefined;
      this.jobs = (await api.list()).jobs;
    } catch (error) {
      this.problem = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async openSource(url: string): Promise<void> {
    if (!/^https:\/\/(www\.)?xiaohongshu\.com\/(explore|search_result|discovery\/item)\/[a-fA-F0-9]{24}(\?.*)?$/.test(url)) {
      this.problem = '这条笔记链接的格式无法识别。';
      return;
    }
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      await context.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'], uri: url });
    } catch {
      this.problem = '系统暂时无法打开这条笔记链接。';
    }
  }

  @Builder
  candidateView(candidate: Candidate, index: number) {
    Column({ space: 7 }) {
      Text(`${index + 1}. ${candidate.name} · ${candidate.score} 分`).fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
      Text(candidate.reason).fontSize(14).fontColor(INK)
      Text(`${candidate.sourceCount} 篇支持笔记 · ${this.budgetLabel(candidate.budgetStatus)}`)
        .fontSize(13).fontColor(MUTED)
      if (candidate.evidenceInsufficient) { Text('证据不足').fontSize(13).fontColor('#8D321E') }
      if (candidate.prices.length) {
        Text(`样本金额 ¥${candidate.prices.join('、¥')}`).fontSize(13).fontColor(MUTED)
      }
      if (candidate.scenarios.length) { Text(`场景 · ${candidate.scenarios.join('、')}`).fontSize(14).fontColor(INK) }
      if (candidate.needs.length) { Text(`需求 · ${candidate.needs.join('、')}`).fontSize(14).fontColor(INK) }
      if (candidate.pains.length) { Text(`痛点 · ${candidate.pains.join('、')}`).fontSize(14).fontColor(INK) }
      ForEach(candidate.evidence, (item: Evidence) => {
        Column({ space: 3 }) {
          Text(item.title).fontSize(14).fontColor(GREEN)
            .decoration({ type: TextDecorationType.Underline })
            .onClick(() => this.openSource(item.url))
          Text(`${item.where}「${item.quote}」`).fontSize(13).fontColor(MUTED)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }, (item: Evidence) => `${item.url}:${item.where}:${item.quote}`)
    }.width('100%').alignItems(HorizontalAlign.Start)
    .padding(12).borderRadius(8).backgroundColor('#F0F2E9')
  }

  @Builder
  categoryView(candidate: Candidate, index: number) {
    Column({ space: 8 }) {
      this.candidateView(candidate, index)
      if (candidate.skus !== undefined) {
        Text('推荐 SKU').fontSize(15).fontWeight(FontWeight.Medium).fontColor(INK)
        if (candidate.skus.length < 2) {
          Text(`第二轮核实了 ${candidate.skus.length}/2 个具体 SKU。`).fontSize(13).fontColor(MUTED)
        }
        if (candidate.skuCoverage) {
          Text(`第二轮已读 ${candidate.skuCoverage.read}/${candidate.skuCoverage.selected} 篇正文 · ${candidate.skuCoverage.commentsRead} 条评论`)
            .fontSize(13).fontColor(MUTED)
        }
        ForEach(candidate.skus, (sku: Candidate, rank: number) => {
          this.candidateView(sku, rank)
        }, (sku: Candidate, rank: number) => `${rank}:${sku.name}`)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Text('节礼').fontSize(31).fontWeight(FontWeight.Bold).fontColor(INK)
        Column({ space: 9 }) {
          Text(this.connected ? '电脑服务已连接' : '连接电脑服务').fontSize(17).fontColor(GREEN)
          TextInput({ text: this.address, placeholder: '电脑地址，例如 http://192.168.1.8:3210' })
            .height(42).onChange((value: string) => { this.address = value })
          TextInput({ text: this.token, placeholder: '电脑服务访问令牌' }).type(InputType.Password)
            .height(42).onChange((value: string) => { this.token = value })
          Button('连接').backgroundColor(GREEN).enabled(!this.busy).onClick(() => this.connect())
        }.width('100%').padding(14).borderRadius(12).backgroundColor(PAPER).alignItems(HorizontalAlign.Start)
        if (this.problem) { Text(this.problem).fontSize(14).fontColor('#8D321E') }
        if (this.connected) {
          Column({ space: 9 }) {
            Text('新建调研').fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
            TextInput({ text: this.festival, placeholder: '节日，例如 圣诞节' }).maxLength(40)
              .height(42).onChange((value: string) => { this.festival = value })
            TextInput({ text: this.recipient, placeholder: '送礼对象，例如 朋友' }).maxLength(40)
              .height(42).onChange((value: string) => { this.recipient = value })
            TextInput({ text: this.budget, placeholder: '预算上限（元）' }).type(InputType.Number)
              .height(42).onChange((value: string) => { this.budget = value })
            Button('开始调研').backgroundColor(GREEN).enabled(!this.busy).onClick(() => this.send())
          }.width('100%').padding(14).borderRadius(12).backgroundColor(PAPER).alignItems(HorizontalAlign.Start)
          Column({ space: 8 }) {
            Row() {
              Text('任务记录').fontSize(17).fontWeight(FontWeight.Medium).fontColor(INK)
              Button('刷新', { type: ButtonType.Normal }).backgroundColor(GREEN)
                .fontSize(13).height(31).enabled(!this.busy).onClick(() => this.refresh())
            }.width('100%').justifyContent(FlexAlign.SpaceBetween)
            if (!this.jobs.length) { Text('暂无任务').fontSize(14).fontColor(MUTED) }
            ForEach(this.jobs, (job: ResearchJob) => {
              Button(`${job.scene.festival} · ${job.scene.recipient} · ${this.statusLabel(job.status)}`, { type: ButtonType.Normal })
                .fontSize(14).fontColor(INK).width('100%').backgroundColor('#E7EEE0')
                .onClick(() => this.openJob(job.id))
            }, (job: ResearchJob) => `${job.id}:${job.status}`)
          }.width('100%').padding(14).borderRadius(12).backgroundColor(PAPER).alignItems(HorizontalAlign.Start)
        }
        if (this.selected) {
          Column({ space: 8 }) {
            Text(`${this.selected.scene.festival} · ${this.selected.scene.recipient}`).fontSize(18).fontColor(INK)
            Text(`${this.statusLabel(this.selected.status)} · ${this.selected.message}`).fontSize(14).fontColor(MUTED)
            if (this.selected.status === 'failed') {
              Button('重新运行').backgroundColor(GREEN).enabled(this.connected && !this.busy)
                .onClick(() => this.send(this.selected?.id ?? ''))
            }
            if (this.report) {
              Text(`去重后 ${this.report.coverage.uniqueFound} 篇 · 已读 ${this.report.coverage.read}/${this.report.coverage.selected} 篇正文 · ${this.report.coverage.commentsRead} 条评论`)
                .fontSize(13).fontColor(MUTED)
              if (!this.report.candidates.length) { Text('本轮样本没有足够的可引用线索。').fontSize(14).fontColor(MUTED) }
              ForEach(this.report.candidates, (candidate: Candidate, index: number) => {
                this.categoryView(candidate, index);
              }, (candidate: Candidate, index: number) => `${this.selected?.id}:${index}:${candidate.name}`)
              Text(this.report.method).fontSize(13).fontColor(MUTED)
              Text(this.report.limitation).fontSize(13).fontColor(MUTED)
            }
          }.width('100%').padding(14).borderRadius(12).backgroundColor(PAPER).alignItems(HorizontalAlign.Start)
        }
      }.width('100%').padding(18).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor('#F4F1E9')
  }
}
