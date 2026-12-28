import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
const privatePath = z.string().min(1).brand<"PrivateDatabasePath">();
const aclScript = String.raw`
$ErrorActionPreference="Stop"
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User
$root=[IO.Path]::GetDirectoryName($env:OTTER_DB_PATH)
if(![IO.Directory]::Exists($root)){
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetOwner($owner)
$acl.SetAccessRuleProtection($true,$false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner,"FullControl","ContainerInherit,ObjectInherit","None","Allow"))
[void][IO.Directory]::CreateDirectory($root,$acl)
}
foreach($item in @($root,$env:OTTER_DB_PATH,($env:OTTER_DB_PATH+"-journal"),($env:OTTER_DB_PATH+"-wal"),($env:OTTER_DB_PATH+"-shm"))){
if($item -ne $root -and ![IO.File]::Exists($item)){continue}
$rights=Get-Acl -LiteralPath $item
$rules=$rights.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
if($rights.GetOwner([Security.Principal.SecurityIdentifier]) -ne $owner -or $rules.Count -eq 0){throw "Private owner required"}
foreach($rule in $rules){
if($rule.IdentityReference -ne $owner -or $rule.AccessControlType -ne "Allow"){throw "Private access required"}
}
if($item -eq $root -and (!$rights.AreAccessRulesProtected -or !($rules | Where-Object {($_.InheritanceFlags -band 1) -and !($_.PropagationFlags -band 1)}))){throw "Private inheritance required"}
}
`;
function check(path: string, directory = false) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (directory ? !entry.isDirectory() : !entry.isFile() || entry.nlink !== 1)
    throw Error("Unsafe database storage");
  if (
    process.platform !== "win32" &&
    (entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0)
  )
    throw Error("Owner-only storage required");
  return true;
}
export function securePath(input: string) {
  if (input === ":memory:") return privatePath.parse(input);
  if (!input || input.startsWith("file:"))
    throw Error("Expected local file path");
  const path = resolve(input);
  const root = dirname(path);
  if (process.platform === "win32") {
    if (!/^[A-Za-z]:\\/.test(path) || path.slice(2).includes(":"))
      throw Error("Expected local drive");
    execFileSync(
      join(
        process.env["SystemRoot"] ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", aclScript],
      {
        env: { ...process.env, OTTER_DB_PATH: path },
        stdio: "pipe",
        windowsHide: true,
      },
    );
  } else if (!check(root, true)) mkdirSync(root, { mode: 0o700 });
  if (!check(root, true)) throw Error("Missing private directory");
  for (const suffix of ["-journal", "-wal", "-shm"]) check(path + suffix);
  if (!check(path)) closeSync(openSync(path, "wx", 0o600));
  if (!check(path)) throw Error("Missing database");
  return privatePath.parse(path);
}
