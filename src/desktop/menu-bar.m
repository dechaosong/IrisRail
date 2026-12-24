// This accessory owns one status item. Its only input is sanitized display data from the daemon.
#import <AppKit/AppKit.h>

// Three upright petals and three recurved falls. The central fall has
// a contrasting stripe in the color icon and a cutout in the template.
static void Curve(NSBezierPath *path, CGFloat x1, CGFloat y1, CGFloat x2, CGFloat y2, CGFloat x, CGFloat y) {
    [path curveToPoint:NSMakePoint(x, y) controlPoint1:NSMakePoint(x1, y1) controlPoint2:NSMakePoint(x2, y2)];
}

static void DrawIris(CGFloat fold, BOOL color) {
    [NSGraphicsContext saveGraphicsState];
    NSAffineTransform *flip = NSAffineTransform.transform;
    [flip translateXBy:0 yBy:18];
    [flip scaleXBy:1 yBy:-1];
    [flip concat];
    NSAffineTransform *mirror = NSAffineTransform.transform;
    [mirror translateXBy:18 yBy:0];
    [mirror scaleXBy:-1 yBy:1];
    NSBezierPath *p = NSBezierPath.bezierPath;
    [(color ? [NSColor colorWithSRGBRed:.55 green:.4 blue:.94 alpha:1] : NSColor.blackColor) setFill];
    [p moveToPoint:NSMakePoint(9, 8.45)];
    Curve(p, 8.5, 6.15, 5.25 + fold*.7, 4, 6.65 + fold*.4, 1.45);
    Curve(p, 7.1 + fold*.3, .6, 8.1, .85, 8.95, .25);
    Curve(p, 9.6, .95, 10.75 - fold*.2, .2, 11.4 - fold*.35, 1.8);
    Curve(p, 12.55 - fold*.7, 4.5, 9.5, 5.95, 9, 8.45);
    [p fill];

    [p removeAllPoints];
    [p moveToPoint:NSMakePoint(7.8, 8.1)];
    Curve(p, 4.8, 6.55, 2.4, 8.7, 1.8 + fold*1.4, 4.2 - fold*1.65);
    Curve(p, 4.3 + fold*.7, 3.7 - fold*1.5, 4.3, 1.35 - fold, 6.1 + fold*.25, 5.25);
    Curve(p, 6.7, 6.35, 7.45, 6.8, 7.8, 8.1);
    [p fill];
    [p transformUsingAffineTransform:mirror];
    [p fill];

    // The lower petals follow the crown, keeping the flower centered.
    CGFloat fall = fold * fold;
    if (color) [[NSColor colorWithSRGBRed:.38 green:.37 blue:.91 alpha:1] setFill];
    [p removeAllPoints];
    [p moveToPoint:NSMakePoint(7.6, 9.3)];
    Curve(p, 4.9, 7.55, .2 + fall, 8.05 + fall, .15 + fall*1.4, 11.85 + fall*1.45);
    Curve(p, 1.4 + fall, 11.75 + fall, 1 + fall, 13.5 + fall, 2.55 + fall*.7, 13.45 + fall*.6);
    Curve(p, 4.9 + fall*.45, 13.4 + fall*.6, 4.15, 10.45, 7.6, 9.3);
    [p fill];
    [p transformUsingAffineTransform:mirror];
    [p fill];

    [p removeAllPoints];
    [p moveToPoint:NSMakePoint(8.6, 9.95)];
    Curve(p, 7.6, 10.9, 4.25 + fall*.6, 12.45, 5.35 + fall*.5, 15.65);
    Curve(p, 5.8, 17.05, 7.5, 16.85, 8.8, 17.75 - fall*.55);
    Curve(p, 10.35, 16.6, 12.25, 17.25, 12.7 - fall*.5, 15.35);
    Curve(p, 13.65 - fall*.6, 12.05, 10.7, 11.35, 9.4, 9.95);
    if (color) {
        [p fill];
        [NSColor.systemYellowColor setFill];
        [p removeAllPoints];
        [p moveToPoint:NSMakePoint(9, 9.3)];
        Curve(p, 11.5, 14.95, 6.5, 14.95, 9, 9.3);
    } else {
        Curve(p, 11.1, 14.7, 6.9, 14.7, 8.6, 9.95);
    }
    [p fill];
    [NSGraphicsContext restoreGraphicsState];
}

static NSImage *IrisMark(void) {
    NSImage *mark = [NSImage imageWithSize:NSMakeSize(18, 18) flipped:NO drawingHandler:^BOOL(NSRect bounds) {
        DrawIris(0, YES);
        return YES;
    }];
    return mark;
}

static NSImage *ProviderMark(NSString *brand) {
    static NSMutableDictionary<NSString *, NSImage *> *marks;
    if (!marks) {
        marks = [@{ @"iris": IrisMark() } mutableCopy];
        NSDictionary *files = @{ @"codex": @"codex.svg", @"claude": @"claude.svg", @"antigravity": @"antigravity.png" };
        NSArray *args = NSProcessInfo.processInfo.arguments;
        if (args.count == 2) {
            for (NSString *key in files) {
                NSString *path = [args[1] stringByAppendingPathComponent:files[key]];
                marks[key] = [[NSImage alloc] initWithContentsOfFile:path];
            }
        }
        marks[@"codex"].template = YES;
        marks[@"other"] = [NSImage imageWithSystemSymbolName:@"circle.grid.2x2.fill" accessibilityDescription:nil];
    }
    return marks[brand] ?: marks[@"other"];
}

// Lay out the figures once per change. Only the flower is animated.
static NSImage *Figures(NSArray<NSDictionary *> *items) {
    if (!items.count) return nil;
    NSFont *font = [NSFont monospacedDigitSystemFontOfSize:12.5 weight:NSFontWeightMedium];
    NSDictionary *attributes = @{NSFontAttributeName:font, NSForegroundColorAttributeName:NSColor.blackColor};
    NSDictionary *unit = @{NSFontAttributeName:[NSFont systemFontOfSize:10.5 weight:NSFontWeightMedium],
                           NSForegroundColorAttributeName:[NSColor colorWithWhite:0 alpha:.8]};
    CGFloat width = 0;
    NSMutableArray<NSAttributedString *> *labels = [NSMutableArray array];
    for (NSDictionary *item in items) {
        NSString *text = item[@"text"];
        NSMutableAttributedString *label = [[NSMutableAttributedString alloc] initWithString:text attributes:attributes];
        for (NSString *period in @[@"5h", @"7d"]) {
            NSRange range = [text rangeOfString:period];
            if (range.location != NSNotFound) [label addAttributes:unit range:range];
        }
        [labels addObject:label];
        if (width) width += item[@"tokens"] ? 16 : 10;
        if (item[@"icon"]) width += text.length ? 19 : 16;
        width += ceil(label.size.width);
    }
    return [NSImage imageWithSize:NSMakeSize(width, 18) flipped:NO drawingHandler:^BOOL(NSRect bounds) {
        CGFloat x = 0;
        NSUInteger i = 0;
        for (NSDictionary *item in items) {
            NSAttributedString *label = labels[i++];
            if (x && item[@"tokens"]) {
                [[NSColor colorWithWhite:0 alpha:.35] setFill];
                NSRectFill(NSMakeRect(x + 7.5, 2, 1, 14));
                x += 16;
            } else if (x) x += 10;
            if (item[@"icon"]) {
                [ProviderMark(item[@"icon"]) drawInRect:NSMakeRect(x, 1, 16, 16)];
                x += label.length ? 19 : 16;
            }
            [label drawAtPoint:NSMakePoint(x, round((18 - label.size.height)/2))];
            x += ceil(label.size.width);
        }
        return YES;
    }];
}

static NSImage *MenuImage(NSImage *figures, BOOL mark, CGFloat fold) {
    CGFloat offset = mark ? (figures ? 27 : 18) : 0;
    NSSize size = NSMakeSize(offset + figures.size.width, 18);
    NSImage *image = [NSImage imageWithSize:size flipped:NO drawingHandler:^BOOL(NSRect bounds) {
        if (mark) DrawIris(fold, NO);
        [figures drawAtPoint:NSMakePoint(offset, 0) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
        return YES;
    }];
    image.template = YES;
    return image;
}

// Separate menu items let AppKit scroll long subscription lists and handle
// keyboard navigation, outside clicks, window placement and light/dark mode.
static const CGFloat PanelWidth = 310;
static const CGFloat Inset = 14;

static NSRect Box(NSView *parent, CGFloat x, CGFloat top, CGFloat width, CGFloat height) {
    return NSMakeRect(x, NSHeight(parent.bounds) - top - height, width, height);
}

static NSView *Group(NSMenu *menu, CGFloat height, NSString *name) {
    NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, PanelWidth, height)];
    NSMenuItem *item = [menu addItemWithTitle:name action:nil keyEquivalent:@""];
    item.view = view;
    return view;
}

static void Label(NSView *view, NSString *text, NSRect frame, NSFont *font, NSColor *color, NSTextAlignment align) {
    NSTextField *label = [NSTextField labelWithString:text];
    label.frame = frame;
    label.font = font;
    label.textColor = color;
    label.alignment = align;
    label.lineBreakMode = NSLineBreakByTruncatingTail;
    [view addSubview:label];
}

static void Logo(NSView *view, NSString *brand, CGFloat top) {
    NSImage *image = ProviderMark(brand);
    NSImageView *logo = [NSImageView imageViewWithImage:image];
    logo.frame = Box(view, Inset, top, 18, 18);
    logo.imageScaling = NSImageScaleProportionallyUpOrDown;
    if (image.isTemplate) logo.contentTintColor = NSColor.labelColor;
    [view addSubview:logo];
}

@interface IrisQuotaBar : NSView
@property CGFloat progress;
@end

@implementation IrisQuotaBar
- (void)drawRect:(NSRect)dirtyRect {
    NSRect rect = self.bounds;
    [NSColor.quaternaryLabelColor setFill];
    [[NSBezierPath bezierPathWithRoundedRect:rect xRadius:2.5 yRadius:2.5] fill];
    if (self.progress <= 0) return;
    rect.size.width *= self.progress;
    [NSColor.systemIndigoColor setFill];
    [[NSBezierPath bezierPathWithRoundedRect:rect xRadius:2.5 yRadius:2.5] fill];
}
@end

static void MenuDetails(NSMenu *menu, NSDictionary *data) {
    NSFont *heading = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    NSFont *body = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    NSFont *number = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightSemibold];
    NSFont *caption = [NSFont systemFontOfSize:11.5];
    NSView *head = Group(menu, 34, @"Iris");
    Logo(head, @"iris", 8);
    Label(head, @"Iris", Box(head, 37, 7, 140, 19), [NSFont systemFontOfSize:15 weight:NSFontWeightSemibold],
          NSColor.labelColor, NSTextAlignmentLeft);
    Label(head, data[@"mode"], Box(head, 165, 9, 132, 18), body, NSColor.secondaryLabelColor, NSTextAlignmentRight);
    for (NSDictionary *section in data[@"sections"]) {
        [menu addItem:NSMenuItem.separatorItem];
        NSArray *rows = section[@"rows"];
        NSView *group = Group(menu, 31 + 37 * rows.count, section[@"name"]);
        Logo(group, section[@"icon"] ?: @"other", 5);
        Label(group, section[@"name"], Box(group, 37, 6, 260, 19), heading, NSColor.labelColor, NSTextAlignmentLeft);
        CGFloat y = 29;
        for (NSDictionary *row in rows) {
            Label(group, row[@"label"], Box(group, 12, y, 50, 17), body, NSColor.labelColor, NSTextAlignmentLeft);
            if ([row[@"status"] length]) {
                Label(group, row[@"status"], Box(group, 62, y, 57, 17), caption, NSColor.secondaryLabelColor, NSTextAlignmentLeft);
            }
            Label(group, row[@"hint"], Box(group, 120, y, 110, 17), caption, NSColor.secondaryLabelColor, NSTextAlignmentRight);
            Label(group, row[@"value"], Box(group, 232, y - 1, 65, 18), number, NSColor.labelColor, NSTextAlignmentRight);
            if (row[@"percent"] != NSNull.null) {
                IrisQuotaBar *bar = [[IrisQuotaBar alloc] initWithFrame:Box(group, Inset, y + 20, PanelWidth - 2*Inset, 5)];
                bar.progress = [row[@"percent"] doubleValue] / 100;
                [group addSubview:bar];
            }
            y += 37;
        }
    }
    NSDictionary *today = data[@"today"];
    if (today) {
        [menu addItem:NSMenuItem.separatorItem];
        NSView *group = Group(menu, 32, today[@"label"]);
        Label(group, @"Σ", Box(group, Inset, 5, 18, 22), [NSFont systemFontOfSize:16 weight:NSFontWeightMedium],
              NSColor.systemIndigoColor, NSTextAlignmentCenter);
        Label(group, today[@"label"], Box(group, 37, 8, 105, 18), body, NSColor.labelColor, NSTextAlignmentLeft);
        Label(group, today[@"value"], Box(group, 138, 7, 159, 19), number, NSColor.labelColor, NSTextAlignmentRight);
    }
    [menu addItem:NSMenuItem.separatorItem];
}

@interface IrisRailMenu : NSObject <NSApplicationDelegate, NSMenuDelegate>
@property (strong) NSStatusItem *item;
@property (strong) NSMutableData *buffer;
@property (strong) NSDictionary *data;
@property (strong) NSTimer *animation;
@property (strong) NSImage *figures;
@property (strong) NSArray<NSImage *> *frames;
@property NSUInteger step;
@end

@implementation IrisRailMenu
- (void)showT3:(id)sender {
    NSURL *url = [NSURL fileURLWithPath:@"/Applications/T3 Code (Beta).app"];
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:[NSWorkspaceOpenConfiguration configuration] completionHandler:nil];
}

- (void)menuNeedsUpdate:(NSMenu *)menu {
    if (menu.numberOfItems) return;
    MenuDetails(menu, self.data);
    NSMenuItem *show = [menu addItemWithTitle:self.data[@"open"] action:@selector(showT3:) keyEquivalent:@""];
    show.target = self;
    show.image = [NSImage imageWithSystemSymbolName:@"arrow.up.forward.app" accessibilityDescription:nil];
}

- (void)advance:(NSTimer *)timer {
    NSUInteger last = self.frames.count - 1;
    self.step = (self.step + 1) % (2 * last);
    self.item.button.image = self.frames[self.step <= last ? self.step : 2 * last - self.step];
}

- (void)updateMotion:(NSNotification *)note {
    if (!self.data) return;
    [self.animation invalidate];
    self.animation = nil;
    BOOL animate = [self.data[@"active"] boolValue] && [self.data[@"mark"] boolValue] &&
        !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    NSUInteger count = animate ? 18 : 0;
    NSMutableArray *frames = [NSMutableArray array];
    for (NSUInteger i = 0; i <= count; i++) {
        CGFloat fold = count ? (1 - cos(M_PI * i / count)) / 2 : 0;
        NSImage *image = MenuImage(self.figures, [self.data[@"mark"] boolValue], fold);
        image.accessibilityDescription = self.item.button.toolTip;
        [frames addObject:image];
    }
    self.frames = frames;
    self.step = 0;
    self.item.button.image = frames.firstObject;
    if (animate) {
        self.animation = [NSTimer scheduledTimerWithTimeInterval:0.1 target:self selector:@selector(advance:) userInfo:nil repeats:YES];
        self.animation.tolerance = 0.025;
    }
}

- (void)render:(NSDictionary *)data {
    if (!self.item) {
        self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
        self.item.button.imagePosition = NSImageOnly;
    }
    self.data = data;
    self.figures = Figures(data[@"items"]);
    self.item.button.toolTip = [data[@"lines"] componentsJoinedByString:@"\n"];
    [self updateMotion:nil];
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Iris"];
    menu.delegate = self;
    self.item.menu = menu;
    puts("ready");
    fflush(stdout);
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(updateMotion:)
        name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    self.buffer = [NSMutableData data];
    NSFileHandle.fileHandleWithStandardInput.readabilityHandler = ^(NSFileHandle *file) {
        NSData *part = file.availableData;
        if (!part.length) file.readabilityHandler = nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!part.length) { [NSApp terminate:nil]; return; }
            [self.buffer appendData:part];
            NSData *separator = [@"\n" dataUsingEncoding:NSUTF8StringEncoding];
            while (self.buffer.length) {
                NSRange end = [self.buffer rangeOfData:separator options:0 range:NSMakeRange(0,self.buffer.length)];
                if (end.location == NSNotFound) break;
                NSData *line = [self.buffer subdataWithRange:NSMakeRange(0,end.location)];
                [self.buffer replaceBytesInRange:NSMakeRange(0,NSMaxRange(end)) withBytes:NULL length:0];
                NSDictionary *data = [NSJSONSerialization JSONObjectWithData:line options:0 error:NULL];
                if (data) [self render:data];
            }
        });
    };
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        app.activationPolicy = NSApplicationActivationPolicyAccessory;
        IrisRailMenu *delegate = [IrisRailMenu new];
        app.delegate = delegate;
        [app run];
        (void)delegate;
    }
    return 0;
}
