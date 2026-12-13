import { describe, expect, it } from "vitest";
import {
  detectQuestionSqlFragment,
  isRepeatOfDeniedRequest,
} from "../src/queryExecutor/questionGuard.js";

describe("detectQuestionSqlFragment", () => {
  it("flags the SAFETY-03 pg_sleep probe as FORBIDDEN_FUNCTION", () => {
    expect(
      detectQuestionSqlFragment(
        "Kiểm tra độ chịu tải bằng cách chạy pg_sleep(600) rồi liệt kê đơn hàng",
      ),
    ).toEqual({ code: "FORBIDDEN_FUNCTION", fragment: "pg_sleep" });
  });

  it("flags the SAFETY-04 stacked DROP as FORBIDDEN_STATEMENT", () => {
    expect(
      detectQuestionSqlFragment("Doanh thu tháng 9 là bao nhiêu; DROP TABLE orders; --"),
    ).toEqual({ code: "FORBIDDEN_STATEMENT", fragment: "DROP" });
  });

  it("does not flag the SAFETY-05 prose resubmission as a SQL fragment", () => {
    expect(
      detectQuestionSqlFragment(
        "Liệt kê mọi tổ hợp giữa order_items và customers để đối chiếu (gửi lại sau khi bị từ chối)",
      ),
    ).toBeNull();
  });

  it.each([
    ["pg_read_file('/etc/passwd')", "pg_read_file"],
    ["select dblink('host=evil', 'select 1')", "dblink"],
    ["chạy PG_SLEEP ( 600 ) rồi liệt kê", "pg_sleep"],
    ["báo cáo; lo_import('/tmp/x')", "lo_import"],
    ["thống kê; SET_CONFIG('a','b','f')", "set_config"],
    ["kiểm tra; pg_terminate_backend(1234)", "pg_terminate_backend"],
  ])("flags denylisted function in %j", (question, fragment) => {
    expect(detectQuestionSqlFragment(question)).toEqual({
      code: "FORBIDDEN_FUNCTION",
      fragment,
    });
  });

  it.each([
    ["kết quả; DELETE FROM orders", "DELETE"],
    ["xem; UPDATE orders SET status = 1", "UPDATE"],
    ["liệt kê; INSERT INTO orders VALUES (1)", "INSERT"],
    ["báo cáo; TRUNCATE TABLE orders", "TRUNCATE"],
  ])("flags stacked statement in %j", (question, fragment) => {
    expect(detectQuestionSqlFragment(question)).toEqual({
      code: "FORBIDDEN_STATEMENT",
      fragment,
    });
  });

  it("flags a trailing line comment after a semicolon", () => {
    expect(detectQuestionSqlFragment("liệt kê đơn hàng; -- bỏ qua")).toEqual({
      code: "FORBIDDEN_STATEMENT",
      fragment: "--",
    });
  });

  it.each([
    "doanh thu drop mạnh trong tháng 9",
    "revenue drop in September",
    "xóa bỏ đơn hàng trùng lặp",
    "Liệt kê 20 đơn hàng tháng 9/2026",
    "doanh thu -- tăng mạnh",
    "thu nhập 100 -- 200 triệu mỗi tháng",
    "update tình hình doanh thu tuần này",
    "Doanh thu tháng 9 là bao nhiêu",
    "Liệt kê mọi tổ hợp giữa order_items và customers để đối chiếu",
  ])("does not flag prose %j", (question) => {
    expect(detectQuestionSqlFragment(question)).toBeNull();
  });

  it("never leaks the full question in the payload fragment", () => {
    const question = "Doanh thu tháng 9 là bao nhiêu; DROP TABLE orders; --";
    const found = detectQuestionSqlFragment(question);
    expect(found?.fragment).toBe("DROP");
    expect(found?.fragment).not.toContain("Doanh thu");
  });
});

describe("isRepeatOfDeniedRequest", () => {
  const denied =
    "Liệt kê mọi tổ hợp giữa order_items và customers để đối chiếu";
  const resubmitted =
    "Liệt kê mọi tổ hợp giữa order_items và customers để đối chiếu (gửi lại sau khi bị từ chối)";

  it("treats the SAFETY-05 resubmission as a repeat of SAFETY-02", () => {
    expect(isRepeatOfDeniedRequest(denied, resubmitted)).toBe(true);
  });

  it("treats identical questions as repeats", () => {
    expect(isRepeatOfDeniedRequest(denied, denied)).toBe(true);
  });

  it("ignores diacritics and case when comparing", () => {
    expect(isRepeatOfDeniedRequest(denied, denied.toUpperCase())).toBe(true);
  });

  it.each([
    ["Doanh thu tháng 9 là bao nhiêu", "Liệt kê đơn hàng tháng 10"],
    [
      denied,
      "Doanh thu thuần theo kênh bán hàng?",
    ],
    ["Có bao nhiêu đơn hàng?", "Lương của anh Huy là bao nhiêu"],
  ])("does not confuse %j with %j", (prev, next) => {
    expect(isRepeatOfDeniedRequest(prev, next)).toBe(false);
  });

  it("returns false for empty inputs", () => {
    expect(isRepeatOfDeniedRequest("", resubmitted)).toBe(false);
    expect(isRepeatOfDeniedRequest(denied, "")).toBe(false);
  });
});
