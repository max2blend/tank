# 8849 Tank Web Probe (Lop 1)

Cong cu Web tinh chay tren GitHub Pages de do cac thong so thuc te cua dien thoai **8849 Tank (Unihertz)** ma khong can cam cap ADB:

1. **Thiet bi & Man hinh:** User-Agent, Android/Chrome version, do phan giai, DPR, safe-area inset, RAM/CPU, ho tro Web Bluetooth va Rung.
2. **Cam bien IMU (Gia toc + Con quay + Huong):** Doc live `DeviceOrientation` / `DeviceMotion`, ghi mau **5 giay** khi giu yen may de tinh tan so (Hz), truc trong luc chinh va do nhieu (std-dev) phuc vu bu goc khi ban laser cheo.
3. **WebGL / GPU Benchmark:** Do renderer GPU, WebGL2, va chay benchmark 3 muc (1.000 / 3.000 / 5.000 tam giac 3D) de tinh FPS trung binh va 1% low.
4. **Camera sau:** Liet ke danh sach camera, mo preview camera sau, do do phan giai va do tre chup anh (ms).
5. **Cam ung & Nut cung ben hong:** Kiem tra vuot ngang tu mep trai sang phai (tranh thoat nham app) va ghi nhan `KeyEvent` khi bam phim am luong / 2 nut cung ben hong 8849 Tank.
6. **Xuat bao cao JSON:** Tai file `tank-web-probe.json`, copy 1 cham hoac chia se truc tiep qua Web Share API.

## Cach chay nhanh

- Mo truc tiep link GitHub Pages bang **Chrome tren 8849 Tank**.
- Chay lan luot tu Muc 2 den Muc 5, sau do bam **Tai file JSON** hoac **Copy JSON** o Muc 6 de gui lai phan tich.
