from PIL import Image, ImageDraw
S = 256
img = Image.new("RGBA", (S, S), (0,0,0,0))
d = ImageDraw.Draw(img)
# 粉色圆角底
d.rounded_rectangle((8,8,S-8,S-8), radius=64, fill=(255,179,200,255))
# 白色播放三角
cx, cy = S/2, S/2
w, h = 74, 96
d.polygon([(cx-w/2+12, cy-h/2), (cx-w/2+12, cy+h/2), (cx+w/2+12, cy)], fill=(255,255,255,255))
img.save(r"D:\乱爬\lianji\public\icon.ico", sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
img.resize((180,180)).save(r"D:\乱爬\lianji\public\icon.png")
print("icon ok")
