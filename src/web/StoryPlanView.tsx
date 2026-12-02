import { parse } from "yaml";
import { storyPlanSchema } from "../shared/contracts";

export function StoryPlanView({ content, currentVolume }: { content: string; currentVolume: number }) {
  let result: ReturnType<typeof storyPlanSchema.safeParse>;
  try { result = storyPlanSchema.safeParse(parse(content)); }
  catch { return <p className="story-plan-error" role="alert">主线规划暂时无法预览。请点击“编辑源码”检查 YAML 格式，再保存重试。</p>; }
  if (!result.success) return <p className="story-plan-error" role="alert">主线规划内容不完整。请点击“编辑源码”检查阶段、事件和分卷目标，再保存重试。</p>;
  const plan = result.data;
  const eventTitles = new Map(plan.events.map((event) => [event.id, event.title]));
  return <article className="story-plan-view" aria-label="全书主线规划">
    <header><h1>{plan.title}</h1><p>共 {plan.totalChapters} 章 · {plan.stages.length} 个阶段 · {plan.volumes.length} 卷</p><p>先查看全书阶段，再核对关键事件与转折、当前卷目标；章节卡会按这份规划逐批细化。</p></header>
    {plan.stages.map((stage, index) => {
      const volumes = plan.volumes.filter((volume) => volume.stageId === stage.id);
      return <details className="story-plan-stage" key={stage.id} open={volumes.some((volume) => volume.volume === currentVolume)}>
        <summary><strong>阶段 {index + 1} · {stage.title}</strong><span>第 {stage.fromChapter}–{stage.toChapter} 章</span></summary>
        <div className="story-plan-stage-body">
          <dl><dt>阶段目标</dt><dd>{stage.goal}</dd><dt>失败代价</dt><dd>{stage.stakes}</dd><dt>结束时的变化</dt><dd>{stage.endingChange}</dd></dl>
          <section aria-label={`${stage.title}的关键事件与转折`}><h2>关键事件与转折</h2><ol className="story-plan-events">{plan.events.filter((event) => event.stageId === stage.id).map((event) => <li key={event.id}>
            <h3>{event.title}</h3><p className="story-plan-range">第 {event.fromChapter}–{event.toChapter} 章</p>
            <dl><dt>起因</dt><dd>{event.cause}</dd><dt>关键转折</dt><dd>{event.turn}</dd><dt>事件结果</dt><dd>{event.outcome}</dd>{event.dependsOn.length > 0 && <><dt>承接事件</dt><dd>{event.dependsOn.map((id) => eventTitles.get(id) ?? id).join("、")}</dd></>}</dl>
          </li>)}</ol></section>
          <section aria-label={`${stage.title}的分卷目标`}><h2>分卷目标</h2>{volumes.map((volume) => <section className="story-plan-volume" key={volume.volume} aria-label={`第 ${volume.volume} 卷目标`}>
            <h3>第 {volume.volume} 卷 · {volume.title}{volume.volume === currentVolume && <span className="story-plan-current">当前卷</span>}</h3><p className="story-plan-range">第 {volume.fromChapter}–{volume.toChapter} 章</p>
            <dl><dt>本卷目标</dt><dd>{volume.goal}</dd><dt>核心冲突</dt><dd>{volume.conflict}</dd><dt>本卷兑现</dt><dd>{volume.payoff}</dd><dt>卷末牵引</dt><dd>{volume.endingHook}</dd><dt>推进事件</dt><dd>{volume.eventIds.map((id) => eventTitles.get(id) ?? id).join("、")}</dd></dl>
          </section>)}</section>
        </div>
      </details>;
    })}
  </article>;
}
