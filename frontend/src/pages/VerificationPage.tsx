import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { Collapse } from "../components/Collapse";
import { EmptyState, PageHeader } from "../components/PageHeader";
import { Select, VerificationChip } from "../components/ui";
import { useToast } from "../lib/context";
import { formatDateTime, shortId } from "../lib/format";

export default function VerificationPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [patchId, setPatchId] = useState("");
  const [form, setForm] = useState({
    test_name: "",
    base_result: "fail",
    patched_result: "pass",
    environment: "本地环境",
    tester: "",
    log_excerpt: "",
  });

  const patches = useQuery({ queryKey: ["patches", ""], queryFn: () => api.patches.list() });
  const records = useQuery({ queryKey: ["verifications"], queryFn: () => api.verifications.list({}) });

  const create = useMutation({
    mutationFn: () => api.verifications.create(patchId, form),
    onSuccess: () => {
      toast.push("验证记录已保存", "success");
      queryClient.invalidateQueries({ queryKey: ["verifications"] });
      setShowForm(false);
      setForm({ ...form, test_name: "", log_excerpt: "" });
    },
    onError: (err: Error) => toast.push(err.message, "error"),
  });

  return (
    <div className="page page-fill">
      <PageHeader
        title="本地验证"
        subtitle="首版验证由你在本地执行：同一项回归测试分别跑原版与修复版，再把结果写回对应补丁版本。"
        actions={
          <button className="btn btn-primary" onClick={() => setShowForm((value) => !value)}>
            {showForm ? "收起表单" : "登记验证结果"}
          </button>
        }
      />

      <Collapse open={showForm}>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="form-grid">
            <div className="field">
              <label className="field-label">补丁版本</label>
              <Select
                value={patchId}
                onChange={setPatchId}
                placeholder="选择要验证的补丁"
                ariaLabel="补丁版本"
                options={(patches.data ?? []).map((patch) => ({
                  value: patch.id,
                  label: `${patch.finding_title || shortId(patch.finding_id)} · v${patch.version_no}`,
                }))}
              />
            </div>
            <div className="field">
              <label className="field-label">测试项</label>
              <input
                className="input"
                placeholder="例如：上传接口命令注入回归"
                value={form.test_name}
                onChange={(event) => setForm({ ...form, test_name: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label">原版结果</label>
              <Select
                value={form.base_result}
                onChange={(next) => setForm({ ...form, base_result: next })}
                ariaLabel="原版结果"
                options={[
                  { value: "fail", label: "问题可复现" },
                  { value: "pass", label: "问题未复现" },
                  { value: "unknown", label: "未记录" },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">修复版结果</label>
              <Select
                value={form.patched_result}
                onChange={(next) => setForm({ ...form, patched_result: next })}
                ariaLabel="修复版结果"
                options={[
                  { value: "pass", label: "通过" },
                  { value: "fail", label: "仍失败" },
                  { value: "unknown", label: "未记录" },
                ]}
              />
            </div>
            <div className="field">
              <label className="field-label">环境标识</label>
              <input
                className="input"
                value={form.environment}
                onChange={(event) => setForm({ ...form, environment: event.target.value })}
              />
            </div>
            <div className="field">
              <label className="field-label">执行人（可选）</label>
              <input
                className="input"
                value={form.tester}
                onChange={(event) => setForm({ ...form, tester: event.target.value })}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label">日志或说明</label>
            <textarea
              className="textarea"
              placeholder="粘贴命令输出、测试步骤或失败堆栈的关键片段"
              value={form.log_excerpt}
              onChange={(event) => setForm({ ...form, log_excerpt: event.target.value })}
            />
          </div>
          <button
            className="btn btn-primary"
            disabled={!patchId || !form.test_name.trim() || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? <span className="spinner dark" /> : null}
            保存记录
          </button>
        </div>
      </Collapse>

      <div className="card fill-card" style={{ padding: 0 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ paddingLeft: 18 }}>测试项</th>
              <th>补丁</th>
              <th>原版</th>
              <th>修复版</th>
              <th>环境</th>
              <th>执行人</th>
              <th>时间</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {(records.data ?? []).map((record) => {
              const state =
                record.patched_result === "pass"
                  ? "verified"
                  : record.patched_result === "fail"
                    ? "failed"
                    : "pending";
              return (
                <tr key={record.id}>
                  <td style={{ paddingLeft: 18 }} className="strong">
                    {record.test_name}
                  </td>
                  <td>
                    <Link className="mono" style={{ fontSize: 11 }} to={`/workspace?finding=${record.finding_id}`}>
                      {shortId(record.patch_id)}
                    </Link>
                  </td>
                  <td className="muted">{record.base_result}</td>
                  <td className="muted">{record.patched_result}</td>
                  <td className="muted">{record.environment}</td>
                  <td className="muted">{record.tester || "-"}</td>
                  <td className="muted">{formatDateTime(record.created_at)}</td>
                  <td>
                    <VerificationChip state={state} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!records.isLoading && !(records.data ?? []).length ? (
          <EmptyState title="还没有验证记录" hint="生成并接受补丁后，在本地对原版与修复版运行同一项回归测试。" />
        ) : null}
      </div>
    </div>
  );
}
