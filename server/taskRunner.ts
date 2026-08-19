import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { emitEvent } from "./events";
import { generateImageAsset } from "./openaiService";
import { insertAsset, insertTask, updateTask } from "./db";
import { resolveDataPath } from "./paths";
import type { AssetRecord, GenerationTask, ImagePlan, ProjectRecord } from "./types";

const generatedRoot = resolveDataPath("generated");

export async function runGenerationQueue(project: ProjectRecord, plans: ImagePlan[]) {
  const selectedPlans = plans.slice(0, project.settings.batchSize);
  const queue = selectedPlans.map((plan) => createTask(project.id, plan));
  queue.forEach(insertTask);

  emitEvent({
    type: "log",
    message: `已创建 ${queue.length} 个生图任务，并发 ${project.settings.concurrency}`
  });

  processQueue(project, selectedPlans, queue).catch((error) => {
    emitEvent({
      type: "log",
      message: `任务队列异常：${error instanceof Error ? error.message : String(error)}`
    });
  });

  return queue;
}

async function processQueue(project: ProjectRecord, plans: ImagePlan[], tasks: GenerationTask[]) {
  const pending = [...tasks];
  const planById = new Map(plans.map((plan) => [plan.id, plan]));
  const workers = Array.from({ length: Math.max(1, project.settings.concurrency) }, async () => {
    while (pending.length > 0) {
      const task = pending.shift();
      if (!task) {
        continue;
      }
      const plan = planById.get(task.planId);
      if (!plan) {
        continue;
      }
      await runOneTask(project, plan, task);
      await sleep(randomDelay(project.settings.delayRangeMs));
    }
  });

  await Promise.all(workers);
  emitEvent({
    type: "log",
    message: "批量生图队列已完成"
  });
}

async function runOneTask(project: ProjectRecord, plan: ImagePlan, task: GenerationTask) {
  const started = Date.now();
  task.status = "running";
  task.updatedAt = new Date().toISOString();
  updateTask(task);
  emitEvent({ type: "task", message: `开始生成：${plan.title}`, task });

  try {
    const image = await generateImageAsset(plan, project.settings);
    const projectDir = path.join(generatedRoot, project.id);
    fs.mkdirSync(projectDir, { recursive: true });
    const fileName = `${task.id}.${image.extension}`;
    const outputPath = path.join(projectDir, fileName);
    fs.writeFileSync(outputPath, Buffer.from(image.b64, "base64"));
    const stat = fs.statSync(outputPath);

    task.status = "succeeded";
    task.outputPath = outputPath;
    task.elapsedMs = Date.now() - started;
    task.updatedAt = new Date().toISOString();
    updateTask(task);

    const asset: AssetRecord = {
      id: randomUUID(),
      projectId: project.id,
      taskId: task.id,
      fileName,
      url: `/assets/generated/${project.id}/${fileName}`,
      bytes: stat.size,
      createdAt: new Date().toISOString()
    };
    insertAsset(asset);
    emitEvent({ type: "asset", message: `生成成功：${plan.title}`, task, asset });
  } catch (error) {
    task.status = "failed";
    task.error = error instanceof Error ? error.message : String(error);
    task.elapsedMs = Date.now() - started;
    task.updatedAt = new Date().toISOString();
    updateTask(task);
    emitEvent({ type: "task", message: `生成失败：${plan.title} - ${task.error}`, task });
  }
}

function createTask(projectId: string, plan: ImagePlan): GenerationTask {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    projectId,
    planId: plan.id,
    status: "queued",
    prompt: plan.prompt,
    negativePrompt: plan.negativePrompt,
    outputPath: null,
    error: null,
    elapsedMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelay(range: [number, number]) {
  const [min, max] = range;
  if (max <= 0) {
    return 0;
  }
  return Math.floor(min + Math.random() * Math.max(0, max - min));
}
