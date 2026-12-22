import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuestionFieldT } from "@shared/contracts/generative-ui";
import {
  QuestionForm,
  MAX_FILE_BYTES,
  isFileAnswer,
  normalizeQuestionValues,
  validateQuestionValues,
  type FileAnswer,
} from "./QuestionForm";

class MockFileReader {
  static instances: MockFileReader[] = [];
  result: string | ArrayBuffer | null = null;
  onload: ((event: ProgressEvent<FileReader>) => void) | null = null;
  onerror: ((event: ProgressEvent<FileReader>) => void) | null = null;
  readAsDataURL = vi.fn((_file: Blob) => {
    this.result = "data:application/octet-stream;base64,QUJDREVGRw==";
    this.onload?.({ target: this } as unknown as ProgressEvent<FileReader>);
  });

  constructor() {
    MockFileReader.instances.push(this);
  }
}

function chooseFile(input: HTMLElement, files: File[]) {
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

function fieldsFixture(): QuestionFieldT[] {
  return [
    { id: "name", label: "Name", kind: "text", required: true, maxLength: 5 },
    {
      id: "count",
      label: "Count",
      kind: "number",
      min: 1,
      max: 10,
      required: true,
    },
    { id: "agree", label: "Agree", kind: "confirm", required: true },
    {
      id: "choice",
      label: "Choice",
      kind: "select",
      required: true,
      options: [
        { value: "x", label: "Option X" },
        { value: "y", label: "Option Y" },
      ],
    },
    {
      id: "tags",
      label: "Tags",
      kind: "multiselect",
      required: true,
      options: [
        { value: "a", label: "Alpha" },
        { value: "b", label: "Beta" },
      ],
    },
    { id: "color", label: "Color", kind: "color" },
    { id: "date", label: "Date", kind: "date", required: true },
    { id: "resume", label: "Resume", kind: "file", required: true },
  ];
}

function validValues(): Record<string, unknown> {
  return {
    name: "Ada",
    count: 5,
    agree: true,
    choice: "x",
    tags: ["a"],
    color: "#112233",
    date: "2026-12-21",
    resume: {
      name: "cv.pdf",
      size: 10,
      type: "application/pdf",
      base64: "QQ==",
    },
  };
}

beforeEach(() => {
  MockFileReader.instances = [];
  vi.stubGlobal("FileReader", MockFileReader);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("validateQuestionValues", () => {
  it("accepts fully valid values for every kind", () => {
    const errors = validateQuestionValues(fieldsFixture(), validValues());
    expect(errors).toEqual({});
  });

  it("reports required, length, bounds, option format and size errors", () => {
    const errors = validateQuestionValues(fieldsFixture(), {
      name: "toolong",
      count: "abc",
      agree: false,
      choice: "nope",
      tags: [],
      color: "red",
      date: "21/12/2026",
      resume: {
        name: "huge.bin",
        size: MAX_FILE_BYTES + 1,
        type: "application/octet-stream",
        base64: "QQ==",
      },
    });
    expect(errors.name).toMatch(/5 characters or fewer/);
    expect(errors.count).toBe("Enter a valid number.");
    expect(errors.agree).toMatch(/confirm/i);
    expect(errors.choice).toBe("Choose a valid option.");
    expect(errors.tags).toBe("Tags is required.");
    expect(errors.color).toBe("Enter a valid hex color.");
    expect(errors.date).toBe("Enter a valid date.");
    expect(errors.resume).toBe("File exceeds the 2 MB limit.");
  });

  it("applies min/max, maxLength and required rules", () => {
    const base = validValues();
    expect(validateQuestionValues(fieldsFixture(), { ...base, count: 0 }).count).toBe("Must be at least 1.");
    expect(validateQuestionValues(fieldsFixture(), { ...base, count: 11 }).count).toBe("Must be at most 10.");
    expect(validateQuestionValues(fieldsFixture(), { ...base, name: "" }).name).toBe("Name is required.");
    expect(validateQuestionValues(fieldsFixture(), { ...base, tags: ["b", "z"] }).tags).toBe("Choose a valid option.");
    expect(validateQuestionValues(fieldsFixture(), { ...base, date: "" }).date).toBe("Date is required.");
    expect(validateQuestionValues(fieldsFixture(), { ...base, resume: null }).resume).toBe("Resume is required.");
    // Optional fields may stay empty.
    const optional: QuestionFieldT[] = [
      { id: "note", label: "Note", kind: "text" },
      { id: "when", label: "When", kind: "date" },
      { id: "n", label: "N", kind: "number" },
      { id: "file", label: "File", kind: "file" },
    ];
    expect(
      validateQuestionValues(optional, {
        note: "",
        when: "",
        n: "",
        file: null,
      }),
    ).toEqual({});
    expect(isFileAnswer({ name: "a", size: 1, type: "text/plain", base64: "QQ==" })).toBe(true);
  });
});

describe("normalizeQuestionValues", () => {
  it("coerces defaults and initial values into typed values", () => {
    const fields: QuestionFieldT[] = [
      { id: "t", label: "T", kind: "text", defaultValue: "hello" },
      { id: "n", label: "N", kind: "number", defaultValue: "3" },
      { id: "b", label: "B", kind: "boolean", defaultValue: true },
      { id: "c", label: "C", kind: "color", defaultValue: "red" },
      { id: "m", label: "M", kind: "multiselect", defaultValue: ["a", 2] },
      { id: "s", label: "S", kind: "select", defaultValue: "x" },
    ];
    const normalized = normalizeQuestionValues(fields, {
      t: "override",
      n: 9,
      c: "#00ff00",
    });
    expect(normalized).toEqual({
      t: "override",
      n: 9,
      b: true,
      c: "#00ff00",
      m: ["a"],
      s: "x",
    });
  });
});

describe("QuestionForm", () => {
  it("renders title, description and initial/default values, then submits typed values", () => {
    const onSubmit = vi.fn();
    const fields: QuestionFieldT[] = [
      { id: "text", label: "Title", kind: "text", defaultValue: "Draft" },
      {
        id: "count",
        label: "Count",
        kind: "number",
        defaultValue: "4",
        help: "How many?",
      },
      { id: "flag", label: "Flag", kind: "boolean", defaultValue: true },
      { id: "accent", label: "Accent", kind: "color", defaultValue: "#ff0000" },
      {
        id: "role",
        label: "Role",
        kind: "select",
        options: [
          { value: "dev", label: "Developer" },
          { value: "ops", label: "Operations" },
        ],
        defaultValue: "dev",
      },
      {
        id: "tools",
        label: "Tools",
        kind: "multiselect",
        options: [
          { value: "git", label: "Git" },
          { value: "docker", label: "Docker" },
        ],
        defaultValue: ["git"],
      },
    ];
    render(
      <QuestionForm
        fields={fields}
        title="Profile"
        description="Tell us about yourself"
        submitLabel="Save profile"
        initialValues={{ text: "Override", count: 7, role: "ops" }}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByRole("heading", { name: "Profile" })).toBeInTheDocument();
    expect(screen.getByText("Tell us about yourself")).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveValue("Override");
    expect(screen.getByLabelText("Count")).toHaveValue(7);
    expect(screen.getByLabelText("Flag")).toBeChecked();
    expect(screen.getByLabelText("Accent")).toHaveValue("#ff0000");
    expect(screen.getByLabelText("Role")).toHaveValue("ops");
    expect(screen.getByText("How many?")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      text: "Override",
      count: 7,
      flag: true,
      accent: "#ff0000",
      role: "ops",
      tools: ["git"],
    });
  });

  it("blocks submission on validation errors and clears them as the user edits", () => {
    const onSubmit = vi.fn();
    render(
      <QuestionForm
        fields={[
          {
            id: "name",
            label: "Name",
            kind: "text",
            required: true,
            maxLength: 5,
            placeholder: "Your name",
          },
          {
            id: "count",
            label: "Count",
            kind: "number",
            required: true,
            min: 1,
            max: 5,
          },
          {
            id: "choice",
            label: "Choice",
            kind: "select",
            required: true,
            options: [{ value: "x", label: "Option X" }],
          },
          { id: "agree", label: "I agree", kind: "confirm", required: true },
        ]}
        onSubmit={onSubmit}
      />,
    );

    const name = screen.getByLabelText("Name");
    expect(name).toHaveAttribute("placeholder", "Your name");
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Name is required.")).toBeInTheDocument();
    expect(screen.getByText("Count is required.")).toBeInTheDocument();
    expect(screen.getByText("Choice is required.")).toBeInTheDocument();
    expect(screen.getByText(/Please confirm "I agree"/)).toBeInTheDocument();
    expect(name).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(name, { target: { value: "toolong" } });
    expect(screen.queryByText("Name is required.")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Count"), {
      target: { value: "9" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Must be 5 characters or fewer.")).toBeInTheDocument();
    expect(screen.getByText("Must be at most 5.")).toBeInTheDocument();

    fireEvent.change(name, { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText("Count"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByText("Must be at least 1.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Count"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByLabelText("Choice"), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByLabelText("I agree"));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      name: "Ada",
      count: 3,
      choice: "x",
      agree: true,
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("supports every field kind and emits typed file/image payloads", () => {
    const onSubmit = vi.fn();
    const fields: QuestionFieldT[] = [
      { id: "name", label: "Full name", kind: "text" },
      { id: "bio", label: "Bio", kind: "textarea", help: "Short summary" },
      { id: "age", label: "Age", kind: "number" },
      { id: "notify", label: "Notify me", kind: "boolean" },
      {
        id: "role",
        label: "Role",
        kind: "select",
        options: [
          { value: "admin", label: "Admin" },
          { value: "user", label: "User" },
        ],
      },
      {
        id: "tools",
        label: "Tools",
        kind: "multiselect",
        options: [
          { value: "git", label: "Git" },
          { value: "docker", label: "Docker" },
          { value: "vim", label: "Vim" },
        ],
      },
      { id: "resume", label: "Resume", kind: "file" },
      { id: "avatar", label: "Avatar", kind: "image" },
      { id: "accent", label: "Accent", kind: "color" },
      { id: "start", label: "Start date", kind: "date" },
      { id: "terms", label: "Terms", kind: "confirm", required: true },
      { id: "output", label: "Output path", kind: "path" },
    ];
    const { container } = render(<QuestionForm fields={fields} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText("Full name"), {
      target: { value: "Ada Lovelace" },
    });
    fireEvent.change(screen.getByLabelText("Bio"), {
      target: { value: "Mathematician" },
    });
    fireEvent.change(screen.getByLabelText("Age"), { target: { value: "42" } });
    fireEvent.click(screen.getByLabelText("Notify me"));
    fireEvent.change(screen.getByLabelText("Role"), {
      target: { value: "admin" },
    });
    fireEvent.click(screen.getByLabelText("Git"));
    fireEvent.click(screen.getByLabelText("Docker"));

    const resume = new File(["abc"], "resume.pdf", { type: "application/pdf" });
    chooseFile(screen.getByLabelText("Resume"), [resume]);
    expect(screen.getByText("resume.pdf")).toBeInTheDocument();

    const avatar = new File(["png"], "avatar.png", { type: "image/png" });
    chooseFile(screen.getByLabelText("Avatar"), [avatar]);
    expect(screen.getByText("avatar.png")).toBeInTheDocument();
    const preview = container.querySelector("img");
    expect(preview).toHaveAttribute("src", "data:image/png;base64,QUJDREVGRw==");

    fireEvent.change(screen.getByLabelText("Accent"), {
      target: { value: "#00ff00" },
    });
    fireEvent.change(screen.getByLabelText("Start date"), {
      target: { value: "2026-12-21" },
    });
    fireEvent.click(screen.getByLabelText("Terms"));
    fireEvent.change(screen.getByLabelText("Output path"), {
      target: { value: "/tmp/out.txt" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const values = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(values).toMatchObject({
      name: "Ada Lovelace",
      bio: "Mathematician",
      age: 42,
      notify: true,
      role: "admin",
      tools: ["git", "docker"],
      accent: "#00ff00",
      start: "2026-12-21",
      terms: true,
      output: "/tmp/out.txt",
    });
    expect(typeof values.age).toBe("number");
    expect(values.resume).toEqual({
      name: "resume.pdf",
      size: 3,
      type: "application/pdf",
      base64: "QUJDREVGRw==",
    } satisfies FileAnswer);
    expect(values.avatar).toEqual({
      name: "avatar.png",
      size: 3,
      type: "image/png",
      base64: "QUJDREVGRw==",
    } satisfies FileAnswer);
  });

  it("rejects oversized files before reading and allows removing a selected file", () => {
    const onSubmit = vi.fn();
    render(<QuestionForm fields={[{ id: "resume", label: "Resume", kind: "file" }]} onSubmit={onSubmit} />);
    const input = screen.getByLabelText("Resume");
    const big = new File([new Uint8Array(MAX_FILE_BYTES + 1)], "huge.bin", {
      type: "application/octet-stream",
    });
    chooseFile(input, [big]);

    expect(MockFileReader.instances).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent(/too large/i);
    expect(screen.queryByText("huge.bin")).not.toBeInTheDocument();

    const small = new File(["ok"], "small.txt", { type: "text/plain" });
    chooseFile(input, [small]);
    expect(MockFileReader.instances).toHaveLength(1);
    expect(screen.getByText("small.txt")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByText("small.txt")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).toHaveBeenCalledWith({ resume: null });
  });

  it("shows a read error when FileReader fails", () => {
    class FailingFileReader extends MockFileReader {
      override readAsDataURL = vi.fn((_file: Blob) => {
        this.onerror?.({
          target: this,
        } as unknown as ProgressEvent<FileReader>);
      });
    }
    vi.stubGlobal("FileReader", FailingFileReader);
    render(<QuestionForm fields={[{ id: "file", label: "File", kind: "file" }]} onSubmit={() => {}} />);
    chooseFile(screen.getByLabelText("File"), [new File(["x"], "x.txt", { type: "text/plain" })]);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not read/i);
  });

  it("supports cancel and busy states", () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const fields: QuestionFieldT[] = [{ id: "name", label: "Name", kind: "text" }];
    const { rerender } = render(
      <QuestionForm fields={fields} onSubmit={onSubmit} onCancel={onCancel} cancelLabel="Discard" submitLabel="Send" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <QuestionForm
        fields={fields}
        onSubmit={onSubmit}
        onCancel={onCancel}
        cancelLabel="Discard"
        submitLabel="Send"
        busy
      />,
    );
    expect(screen.getByTestId("question-form")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
    expect(screen.getByLabelText("Name")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
