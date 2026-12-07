using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

/// <summary>
/// Launcher nativo do Skill Recorder cucumber.
/// Inicia o runtime Node embarcado na propria pasta e mantem a janela oculta.
/// Mantido deliberadamente simples: toda a logica da ferramenta vive no Node.
/// </summary>
internal static class Launcher
{
    private const string ToolEntry = @"bin\qa-skill.js";
    private const string RuntimeNode = @"runtime\node.exe";

    [STAThread]
    private static int Main(string[] args)
    {
        string baseDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        string node = Path.Combine(baseDir, RuntimeNode);
        string entry = Path.Combine(baseDir, ToolEntry);

        if (!File.Exists(node))
        {
            node = "node.exe";
        }

        if (!File.Exists(entry))
        {
            MessageBox.Show(
                "Arquivo nao encontrado: " + entry + "\n\nCopie a pasta completa do Skill Recorder cucumber.",
                "Skill Recorder cucumber",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        var startInfo = new ProcessStartInfo
        {
            FileName = node,
            Arguments = "\"" + entry + "\" " + string.Join(" ", args),
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };

        try
        {
            using (Process process = Process.Start(startInfo))
            {
                var errors = new StringBuilder();
                process.OutputDataReceived += (s, e) => { };
                process.ErrorDataReceived += (s, e) => { if (e.Data != null) errors.AppendLine(e.Data); };
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                process.WaitForExit();
                if (process.ExitCode != 0)
                {
                    MessageBox.Show(
                        errors.Length > 0 ? errors.ToString() : "Nao foi possivel iniciar o aplicativo.",
                        "Skill Recorder cucumber",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }
                return process.ExitCode;
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "Falha ao iniciar o Node:\n" + error.Message +
                "\n\nInstale o Node.js 18+ ou use a pasta portatil completa.",
                "Skill Recorder cucumber",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }
    }
}
