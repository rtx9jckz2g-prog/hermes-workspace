from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
import colorsys

W, H = 1240, 720
UI_W = 190
WORLD_X = UI_W
WORLD_W = W - UI_W * 2
ROOT = Path(__file__).resolve().parents[1]
ASSET_DIR = ROOT / 'public' / 'assets' / 'fleet' / 'lpc'
atlas = Image.open(ASSET_DIR / 'lpc-interior.png').convert('RGBA')
male_sheet = Image.open(ASSET_DIR / 'lpc-male-full.png').convert('RGBA')
sara_sheet = Image.open(ASSET_DIR / 'lpc-sara-full.png').convert('RGBA')

img=Image.new('RGBA',(W,H),(17,31,42,255))
d=ImageDraw.Draw(img)
try:
    font=ImageFont.truetype('/System/Library/Fonts/Monaco.ttf',12)
    font_b=ImageFont.truetype('/System/Library/Fonts/Monaco.ttf',14)
    font_h=ImageFont.truetype('/System/Library/Fonts/Monaco.ttf',18)
except:
    font=ImageFont.load_default(); font_b=font; font_h=font

def pxrect(box,fill,outline=None,w=1):
    d.rectangle(box,fill=fill,outline=outline,width=w)

def tint_box(box, color, alpha):
    x0, y0, x1, y1 = box
    overlay = Image.new('RGBA', (x1 - x0, y1 - y0), (*color, alpha))
    img.alpha_composite(overlay, (x0, y0))

def tile(x,y): return atlas.crop((x*32,y*32,x*32+32,y*32+32))
def crop(x,y,w=1,h=1): return atlas.crop((x*32,y*32,(x+w)*32,(y+h)*32))
def paste(sprite,x,y,flip=False):
    if flip: sprite=sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    img.alpha_composite(sprite,(int(x),int(y)))

def tile_fill(box,coord,alt=None):
    x0,y0,x1,y1=box
    for yy in range(y0,y1,32):
        for xx in range(x0,x1,32):
            t=tile(*(alt if alt and ((xx//32+yy//32)%5==0) else coord))
            paste(t,xx,yy)

def text(x,y,s,fill=(220,232,225),f=font): d.text((x,y),s,font=f,fill=fill)

def room(box,title,floor=(0,3),accent=(226,178,96)):
    x0,y0,x1,y1=box
    # deep drop shadow and cutaway outer wall
    pxrect((x0+8,y0+10,x1+12,y1+14),(30,27,33,180))
    pxrect((x0-8,y0-20,x1+8,y1+8),(64,39,35),outline=(25,21,26),w=4)
    pxrect((x0-3,y0-15,x1+3,y1+3),(126,78,49),outline=(218,158,80),w=3)
    # wallpaper band and inner floor
    pxrect((x0+3,y0-9,x1-3,y0+20),(69,53,57))
    for xx in range(x0+8,x1-8,16):
        pxrect((xx,y0-5,xx+8,y0-2),(176,113,66))
    tile_fill((x0+4,y0+20,x1-4,y1-4),floor,(1,4) if floor==(0,3) else None)
    # lower wall lip
    pxrect((x0,y1-6,x1,y1+6),(48,34,36),outline=(186,120,67),w=2)
    # room sign
    tw=max(140,len(title)*9+28)
    pxrect((x0+14,y0-30,x0+14+tw,y0-5),(22,31,40),outline=accent,w=2)
    text(x0+26,y0-24,title,fill=(248,235,201),f=font_b)

def desk(x,y,w=74,screen=(91,221,220)):
    pxrect((x,y,x+w,y+26),(113,67,48),outline=(48,35,35),w=2)
    pxrect((x+5,y+4,x+w-5,y+9),(168,101,61))
    # monitor
    mx=x+w//2-16
    pxrect((mx,y-21,mx+32,y+2),(22,30,39),outline=(91,84,75),w=2)
    pxrect((mx+4,y-17,mx+28,y-3),(13,48,57))
    pxrect((mx+6,y-15,mx+25,y-12),screen)
    pxrect((mx+14,y+2,mx+18,y+8),(67,55,52))
    # keyboard/chair
    pxrect((x+w//2-13,y+11,x+w//2+13,y+15),(44,43,47))
    pxrect((x+w//2-14,y+31,x+w//2+14,y+48),(47,58,63),outline=(22,28,33),w=2)

def server(x,y,color=(77,210,180)):
    pxrect((x,y,x+40,y+78),(25,31,40),outline=(92,93,100),w=3)
    for yy in range(y+10,y+67,14):
        pxrect((x+6,yy,x+34,yy+8),(40,55,63))
        pxrect((x+27,yy+2,x+31,yy+5),color)

def plant(x,y,scale=1):
    # crisp custom pixel plant
    pxrect((x+10*scale,y+28*scale,x+26*scale,y+43*scale),(124,68,48),outline=(58,43,39),w=max(1,scale))
    col1=(48,132,74); col2=(86,184,98)
    for bx,by in [(4,20),(12,12),(21,15),(28,21),(15,2),(3,9),(27,7)]:
        pxrect((x+bx*scale,y+by*scale,x+(bx+10)*scale,y+(by+10)*scale),col1)
        pxrect((x+(bx+3)*scale,y+(by+2)*scale,x+(bx+7)*scale,y+(by+5)*scale),col2)

def sofa(x,y,color=(92,112,88)):
    pxrect((x,y,x+86,y+40),(46,48,50),outline=(25,27,30),w=2)
    pxrect((x+5,y+5,x+81,y+31),color,outline=(37,44,42),w=2)
    pxrect((x+8,y+9,x+39,y+28),(116,142,105))
    pxrect((x+47,y+9,x+78,y+28),(116,142,105))

def fountain(cx,cy):
    pxrect((cx-54,cy-28,cx+54,cy+28),(111,116,101),outline=(41,57,56),w=4)
    pxrect((cx-46,cy-21,cx+46,cy+21),(47,148,170),outline=(148,211,205),w=3)
    pxrect((cx-8,cy-34,cx+8,cy+18),(184,194,166),outline=(68,87,82),w=2)
    pxrect((cx-3,cy-43,cx+3,cy-28),(173,235,235))
    pxrect((cx-24,cy-15,cx-18,cy+2),(112,221,229))
    pxrect((cx+18,cy-15,cx+24,cy+2),(112,221,229))

def tree(x,y):
    pxrect((x+18,y+35,x+25,y+62),(72,48,38))
    for bx,by,c in [(4,20,(22,70,50)),(18,4,(31,102,63)),(29,18,(25,83,54)),(11,10,(45,121,69))]:
        pxrect((x+bx,y+by,x+bx+25,y+by+25),c,outline=(13,47,38),w=2)

def lamp(x, y):
    pxrect((x-2,y,x+3,y+27),(38,45,48))
    pxrect((x-7,y-7,x+8,y+4),(119,91,52),outline=(31,38,42),w=2)
    pxrect((x-4,y-4,x+5,y+1),(255,213,102))
    for dx,dy in [(-12,2),(10,2),(-7,8),(7,8)]:
        pxrect((x+dx,y+dy,x+dx+4,y+dy+3),(147,119,66))

def rug(x,y,w,h,color,accent):
    pxrect((x,y,x+w,y+h),(33,38,42),outline=(20,25,29),w=2)
    pxrect((x+4,y+4,x+w-4,y+h-4),color,outline=accent,w=2)
    for xx in range(x+10,x+w-8,14):
        pxrect((xx,y+8,xx+5,y+h-8),accent)

def wall_panel(x,y,w,title,color):
    pxrect((x,y,x+w,y+38),(16,29,37),outline=color,w=2)
    pxrect((x+6,y+7,x+w-6,y+12),color)
    for i,height in enumerate((8,14,20,11,17)):
        pxrect((x+10+i*13,y+31-height,x+17+i*13,y+31),color)
    text(x+8,y+41,title,fill=(206,219,210),f=font)

def agent_frame(sheet,row=10,col=0):
    return sheet.crop((col*64,row*64,col*64+64,row*64+64))
def hue_shift(sprite,amount):
    px=sprite.load(); out=sprite.copy(); op=out.load()
    for y in range(sprite.height):
        for x in range(sprite.width):
            r,g,b,a=px[x,y]
            if a<10: continue
            h,s,v=colorsys.rgb_to_hsv(r/255,g/255,b/255)
            # retain skin and near-neutral outline; shift saturated clothes/hair
            if s>.42 and not (r>150 and g>85 and b<110):
                h=(h+amount)%1
                rr,gg,bb=colorsys.hsv_to_rgb(h,s,v)
                op[x,y]=(int(rr*255),int(gg*255),int(bb*255),a)
    return out

def place_agent(sprite,x,y,status='idle',selected=False):
    # sprite shadow
    d.ellipse((x+17,y+51,x+49,y+61),fill=(8,14,18,120))
    paste(sprite,x,y)
    colors={'idle':(92,219,151),'work':(74,203,230),'review':(244,192,83),'blocked':(239,95,107),'offline':(105,117,127)}
    c=colors[status]
    if selected:
        d.rounded_rectangle((x-4,y-5,x+68,y+68),8,outline=(255,230,133),width=3)
    d.ellipse((x+48,y+2,x+60,y+14),fill=c,outline=(16,25,31),width=2)

# Global background: dark garden campus with warm room lighting.
pxrect((0,0,W,H),(12,23,33))
pxrect((UI_W,0,W-UI_W,H),(20,57,46))
# grass texture and tiny flower lights
for y in range(0,H,16):
    for x in range(UI_W,W-UI_W,16):
        if (x//16+y//16)%3==0: pxrect((x+3,y+5,x+6,y+7),(34,82,57))
        if (x//16+y//16)%17==0: pxrect((x+10,y+11,x+13,y+14),(211,164,83))
# stone paths
pxrect((535,0,705,H),(70,72,65))
pxrect((UI_W,315,W-UI_W,420),(70,72,65))
for y in range(4,H,22): pxrect((548,y,555,y+10),(103,99,79))
for x in range(UI_W+5,W-UI_W,24): pxrect((x,330,x+12,337),(103,99,79))

# Rooms patterned after reference: two upper teams + one lower operations room.
mini_box=(220,75,540,300)
mac_box=(700,65,1020,300)
ice_box=(440,445,800,670)
room(mini_box,'MINI  ·  MISSION CONTROL',(0,3),(84,210,221))
room(mac_box,'MAC STUDIO  ·  BUILD LAB',(0,3),(95,212,146))
room(ice_box,'ICE  ·  WINDOWS OPS',(1,4),(180,135,239))
# Team-colored night lighting while preserving the LPC floor texture.
tint_box((224,95,536,296),(25,77,57),42)
tint_box((704,85,1016,296),(27,55,106),62)
tint_box((444,465,796,666),(78,38,106),68)

# Mini room: bookcases, desks, couch, plants, review nook.
paste(crop(0,6,2,2),235,103)
paste(crop(3,6,2,2),462,103)
wall_panel(333,106,92,'REVIEW BOARD',(84,210,221))
rug(276,196,170,68,(51,92,88),(84,210,221))
for x,y in [(300,150),(390,150),(300,225),(390,225)]: desk(x,y,70,(80,213,229))
sofa(232,244,(72,128,108)); plant(484,228)
paste(crop(1,10,1,1),264,101)

# Mac build lab: dense workstations + server rack + storage.
paste(crop(0,6,2,2),716,93)
paste(crop(5,6,2,2),933,93)
wall_panel(810,96,100,'BUILD MATRIX',(95,212,146))
rug(752,191,178,70,(43,78,66),(95,212,146))
for x,y in [(760,145),(850,145),(760,222),(850,222)]: desk(x,y,72,(92,228,161))
server(954,170,(88,230,167)); plant(709,227)

# Ice room: command table, shelves, lounge, fireplace and plants.
paste(crop(0,6,2,2),455,474)
paste(crop(5,6,2,2),720,474)
wall_panel(570,478,104,'PAGE OPS',(180,135,239))
rug(536,574,184,72,(72,55,91),(180,135,239))
desk(545,520,80,(180,145,245)); desk(640,520,80,(180,145,245))
sofa(458,607,(101,91,142)); plant(736,596)
paste(crop(11,3,2,3),670,566)

# Courtyard with fountain, trees, benches and dispatch paths.
fountain(620,375)
for x,y in [(260,330),(330,380),(900,330),(825,380),(475,345),(735,345)]: tree(x,y)
for x,y in [(410,338),(830,338),(530,410),(710,410)]: lamp(x,y)
for x,y in [(425,390),(765,390)]:
    pxrect((x,y,x+74,y+18),(103,67,45),outline=(48,41,39),w=2)
    for xx in range(x+7,x+68,13): pxrect((xx,y+3,xx+7,y+14),(176,115,65))

# Empty UI frames; Phaser writes all live data and agents at runtime.
pxrect((0,0,UI_W,H),(16,27,38),outline=(55,78,88),w=2)
pxrect((12,14,178,58),(25,43,54),outline=(76,157,139),w=2)
text(24,24,'AI FLEET OFFICE',fill=(236,237,208),f=font_h)
text(24,46,'COMPANY TEAM ROSTER',fill=(91,190,165),f=font)
for y,c in [(78,(73,210,222)),(178,(96,209,146)),(278,(180,141,238))]:
    pxrect((12,y,178,y+88),(25,39,50),outline=c,w=2)
pxrect((12,392,178,548),(21,35,46),outline=(61,83,92),w=2)
text(24,404,'TASK ACTIVITY',fill=(239,190,87),f=font_b)
pxrect((12,575,178,697),(21,35,46),outline=(61,83,92),w=2)
text(24,588,'WORLD STATE',fill=(105,197,175),f=font_b)
rx=W-UI_W
pxrect((rx,0,W,H),(16,27,38),outline=(55,78,88),w=2)
pxrect((rx+12,14,W-12,66),(25,43,54),outline=(79,198,213),w=2)
text(rx+24,23,'SELECTED AGENT',fill=(92,211,222),f=font)
pxrect((rx+12,154,W-12,340),(22,36,47),outline=(55,79,89),w=2)
pxrect((rx+12,356,W-12,520),(22,36,47),outline=(55,79,89),w=2)
text(rx+24,370,'CURRENT TASK',fill=(239,190,87),f=font_b)
pxrect((rx+12,536,W-12,697),(22,36,47),outline=(55,79,89),w=2)
text(rx+24,550,'CAPABILITIES',fill=(109,202,178),f=font_b)
out = ASSET_DIR / 'fleet-office-bg.png'
img.convert('RGB').save(out, quality=96)
print(out)
