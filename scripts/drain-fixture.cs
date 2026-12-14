// One text box that can handle each character slowly, and reports its own identity.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
class DrainFixture {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [STAThread] static void Main(string[] args) {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    Application.EnableVisualStyles();
    string report=args[0]; int delay=int.Parse(args[1]), left=int.Parse(args[2]);
    var form=new Form { Text="Window Use drain verification", StartPosition=FormStartPosition.Manual, Location=new Point(left,120), Size=new Size(520,220) };
    var box=new TextBox { Location=new Point(25,35), Size=new Size(440,30) };
    form.Controls.Add(box);
    Action save=()=>{ try { File.WriteAllText(report+".text",box.Text); } catch(IOException) {} };
    box.TextChanged+=(s,e)=>{ if(delay>0 && box.Text.Length>0)Thread.Sleep(delay); save(); };
    Action<bool> active=value=>{ try { File.WriteAllText(report+".active",value?"1":"0"); } catch(IOException) {} };
    form.Activated+=(s,e)=>active(true); form.Deactivate+=(s,e)=>active(false);
    form.Shown+=(s,e)=>{
      form.Activate(); box.Focus(); save();
      var point=box.PointToScreen(new Point(box.Width/2,box.Height/2)); var self=Process.GetCurrentProcess();
      File.WriteAllText(report+".tmp","{\"hwnd\":\"0x"+form.Handle.ToInt64().ToString("x")+"\",\"pid\":"+self.Id+",\"created\":\"0x"+self.StartTime.ToFileTime().ToString("x")+"\",\"x\":"+point.X+",\"y\":"+point.Y+"}");
      File.Move(report+".tmp",report);
    };
    Application.Run(form);
  }
}
