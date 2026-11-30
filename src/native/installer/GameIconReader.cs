using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

internal static class GameIconReader
{
    private delegate bool NameCallback(IntPtr module, IntPtr type, IntPtr name, IntPtr extra);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryEx(string file, IntPtr unused, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumResourceNames(IntPtr module, IntPtr type, NameCallback callback, IntPtr extra);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint SizeofResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LockResource(IntPtr handle);

    private static byte[] ReadResource(IntPtr module, IntPtr name, int type)
    {
        var resource = FindResource(module, name, new IntPtr(type));
        if (resource == IntPtr.Zero) throw new InvalidDataException("Missing icon resource.");
        uint size = SizeofResource(module, resource);
        if (size == 0 || size > 16 * 1024 * 1024) throw new InvalidDataException("Invalid icon resource size.");
        var memory = LockResource(LoadResource(module, resource));
        if (memory == IntPtr.Zero) throw new InvalidDataException("Cannot read icon resource.");
        var bytes = new byte[size];
        Marshal.Copy(memory, bytes, 0, bytes.Length);
        return bytes;
    }

    private static int Main(string[] args)
    {
        IntPtr module = IntPtr.Zero, groupName = IntPtr.Zero;
        bool allocatedName = false;
        try
        {
            // Map the image as resources only. The game's entry point never runs.
            module = LoadLibraryEx(args[0], IntPtr.Zero, 0x02 | 0x20);
            if (module == IntPtr.Zero) throw new IOException("Cannot open the game's PE resources.");
            EnumResourceNames(module, new IntPtr(14), delegate(IntPtr ignored, IntPtr type, IntPtr name, IntPtr extra) {
                allocatedName = (name.ToInt64() & ~0xffffL) != 0;
                groupName = allocatedName ? Marshal.StringToHGlobalUni(Marshal.PtrToStringUni(name)) : name;
                return false;
            }, IntPtr.Zero);
            if (groupName == IntPtr.Zero) throw new InvalidDataException("Game has no embedded icon. Provide a project .ico via --icon.");
            byte[] group = ReadResource(module, groupName, 14);
            if (group.Length < 6 || BitConverter.ToUInt16(group, 2) != 1) throw new InvalidDataException("Invalid icon group.");
            int count = BitConverter.ToUInt16(group, 4);
            if (count < 1 || count > 256 || group.Length < 6 + 14 * count) throw new InvalidDataException("Invalid icon group size.");
            var images = new List<byte[]>(count);
            int size = 6 + 16 * count;
            for (int i = 0; i < count; i++)
            {
                var id = new IntPtr(BitConverter.ToUInt16(group, 6 + 14 * i + 12));
                var image = ReadResource(module, id, 3);
                size += image.Length;
                if (size > 32 * 1024 * 1024) throw new InvalidDataException("Icon group exceeds size limit.");
                images.Add(image);
            }
            using (var writer = new BinaryWriter(File.Create(args[1])))
            {
                writer.Write(group, 0, 6);
                int offset = 6 + 16 * count;
                for (int i = 0; i < count; i++)
                {
                    writer.Write(group, 6 + 14 * i, 8);
                    writer.Write(images[i].Length);
                    writer.Write(offset);
                    offset += images[i].Length;
                }
                foreach (var image in images) writer.Write(image);
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
        finally
        {
            if (allocatedName) Marshal.FreeHGlobal(groupName);
            if (module != IntPtr.Zero) FreeLibrary(module);
        }
    }
}
