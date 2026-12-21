"""MAVLink v1/v2 frames, read only, for the isolated link test.

Only decoding, only the messages listed below, never a reply: nothing here can
command a vehicle. The message layouts are the common dialect's; each layout's
CRC_EXTRA is computed from its own field list the way the MAVLink generator
does, so a field written wrongly here fails the published constant in the test
rather than silently decoding garbage.
"""
import struct

# name -> (struct code, size). Wire order is by size, largest first, keeping
# the declared order among equals. Extension fields follow in the order they
# were declared and take no part in the checksum.
TYPES = {'uint64_t': ('Q', 8), 'int64_t': ('q', 8), 'double': ('d', 8), 'uint32_t': ('I', 4), 'int32_t': ('i', 4),
         'float': ('f', 4), 'uint16_t': ('H', 2), 'int16_t': ('h', 2), 'uint8_t': ('B', 1), 'int8_t': ('b', 1)}

# id, name, fields as "type name" or "type[n] name", in the order the dialect declares them,
# then (for the two messages whose extensions the link test reads) the extension fields.
DEFINITIONS = (
    (0, 'HEARTBEAT', ('uint32_t custom_mode', 'uint8_t type', 'uint8_t autopilot', 'uint8_t base_mode',
                      'uint8_t system_status', 'uint8_t mavlink_version')),
    (1, 'SYS_STATUS', ('uint32_t onboard_control_sensors_present', 'uint32_t onboard_control_sensors_enabled',
                       'uint32_t onboard_control_sensors_health', 'uint16_t load', 'uint16_t voltage_battery',
                       'int16_t current_battery', 'int8_t battery_remaining', 'uint16_t drop_rate_comm',
                       'uint16_t errors_comm', 'uint16_t errors_count1', 'uint16_t errors_count2',
                       'uint16_t errors_count3', 'uint16_t errors_count4')),
    (24, 'GPS_RAW_INT', ('uint64_t time_usec', 'uint8_t fix_type', 'int32_t lat', 'int32_t lon', 'int32_t alt',
                         'uint16_t eph', 'uint16_t epv', 'uint16_t vel', 'uint16_t cog', 'uint8_t satellites_visible'),
     ('int32_t alt_ellipsoid', 'uint32_t h_acc', 'uint32_t v_acc', 'uint32_t vel_acc', 'uint32_t hdg_acc', 'uint16_t yaw')),
    (26, 'SCALED_IMU', ('uint32_t time_boot_ms', 'int16_t xacc', 'int16_t yacc', 'int16_t zacc', 'int16_t xgyro',
                        'int16_t ygyro', 'int16_t zgyro', 'int16_t xmag', 'int16_t ymag', 'int16_t zmag')),
    (29, 'SCALED_PRESSURE', ('uint32_t time_boot_ms', 'float press_abs', 'float press_diff', 'int16_t temperature')),
    (30, 'ATTITUDE', ('uint32_t time_boot_ms', 'float roll', 'float pitch', 'float yaw', 'float rollspeed',
                      'float pitchspeed', 'float yawspeed')),
    (33, 'GLOBAL_POSITION_INT', ('uint32_t time_boot_ms', 'int32_t lat', 'int32_t lon', 'int32_t alt',
                                 'int32_t relative_alt', 'int16_t vx', 'int16_t vy', 'int16_t vz', 'uint16_t hdg')),
    (36, 'SERVO_OUTPUT_RAW', ('uint32_t time_usec', 'uint8_t port', 'uint16_t servo1_raw', 'uint16_t servo2_raw',
                              'uint16_t servo3_raw', 'uint16_t servo4_raw', 'uint16_t servo5_raw', 'uint16_t servo6_raw',
                              'uint16_t servo7_raw', 'uint16_t servo8_raw'),
     tuple('uint16_t servo%d_raw' % channel for channel in range(9, 17))),
    (74, 'VFR_HUD', ('float airspeed', 'float groundspeed', 'int16_t heading', 'uint16_t throttle', 'float alt',
                     'float climb')),
    (105, 'HIGHRES_IMU', ('uint64_t time_usec', 'float xacc', 'float yacc', 'float zacc', 'float xgyro', 'float ygyro',
                          'float zgyro', 'float xmag', 'float ymag', 'float zmag', 'float abs_pressure',
                          'float diff_pressure', 'float pressure_alt', 'float temperature', 'uint16_t fields_updated')),
    (147, 'BATTERY_STATUS', ('uint8_t id', 'uint8_t battery_function', 'uint8_t type', 'int16_t temperature',
                             'uint16_t[10] voltages', 'int16_t current_battery', 'int32_t current_consumed',
                             'int32_t energy_consumed', 'int8_t battery_remaining')),
    (245, 'EXTENDED_SYS_STATE', ('uint8_t vtol_state', 'uint8_t landed_state')),
    (291, 'ESC_STATUS', ('uint8_t index', 'uint64_t time_usec', 'int32_t[4] rpm', 'float[4] voltage', 'float[4] current')),
    (375, 'ACTUATOR_OUTPUT_STATUS', ('uint64_t time_usec', 'uint32_t active', 'float[32] actuator')),
)


def x25(data, crc=0xFFFF):
    for byte in data:
        tmp = byte ^ (crc & 0xFF)
        tmp = (tmp ^ (tmp << 4)) & 0xFF
        crc = ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xFFFF
    return crc


class Message:
    """One message layout: how its payload is laid out and what it hashes to."""

    def __init__(self, number, name, declared, extensions=()):
        def parsed(texts):
            fields = []
            for text in texts:
                kind, field = text.split()
                count = 1
                if '[' in kind:
                    kind, _, rest = kind.partition('[')
                    count = int(rest[:-1])
                fields.append((field, kind, count))
            return fields
        # A stable sort: equal sizes keep the order they were declared in.
        base = tuple(sorted(parsed(declared), key=lambda item: -TYPES[item[1]][1]))
        self.fields = base + tuple(parsed(extensions))
        self.number, self.name = number, name
        self.format = '<' + ''.join((str(count) if count > 1 else '') + TYPES[kind][0] for _, kind, count in self.fields)
        self.size = struct.calcsize(self.format)
        crc = x25((name + ' ').encode())
        for field, kind, count in base:
            crc = x25((kind + ' ' + field + ' ').encode(), crc)
            if count > 1:
                crc = x25(bytes((count,)), crc)
        self.crc_extra = (crc & 0xFF) ^ (crc >> 8)

    def decode(self, payload):
        # v2 drops trailing zero bytes; a v1 frame, or an older sender, stops before the extensions.
        body = bytes(payload[:self.size]).ljust(self.size, b'\0')
        values = iter(struct.unpack(self.format, body))
        result = {}
        for field, _, count in self.fields:
            result[field] = next(values) if count == 1 else tuple(next(values) for _ in range(count))
        return result

    def encode(self, **values):
        """The payload for these values; used by tests and by a stand-in sender."""
        flat = []
        for field, _, count in self.fields:
            value = values.get(field, 0 if count == 1 else (0,) * count)
            flat.extend(value if count > 1 else (value,))
        return struct.pack(self.format, *flat)


MESSAGES = {entry[0]: Message(*entry) for entry in DEFINITIONS}
BY_NAME = {message.name: message for message in MESSAGES.values()}
V1, V2 = 0xFE, 0xFD
SIGNED = 0x01


class Frame:
    __slots__ = ('system', 'component', 'sequence', 'number', 'name', 'fields')

    def __init__(self, system, component, sequence, number, name, fields):
        self.system, self.component, self.sequence = system, component, sequence
        self.number, self.name, self.fields = number, name, fields


def frames(datagram, counts=None):
    """Every whole frame in one datagram. A listed message is returned only if it
    passes its checksum; any other message is returned with no name and no fields.

    `counts` is told what was met: 'unknown' for a message outside the list
    above, 'bad' for a frame that is cut short or fails."""
    counts = counts if counts is not None else {}
    data, at, found = memoryview(datagram), 0, []
    while at < len(data):
        magic = data[at]
        if magic not in (V1, V2):
            at += 1
            continue
        header = 6 if magic == V1 else 10
        if at + header > len(data):
            counts['bad'] = counts.get('bad', 0) + 1
            break
        length = data[at + 1]
        if magic == V1:
            sequence, system, component, number = data[at + 2], data[at + 3], data[at + 4], data[at + 5]
            signature = 0
        else:
            incompatible = data[at + 2]
            sequence, system, component = data[at + 4], data[at + 5], data[at + 6]
            number = data[at + 7] | data[at + 8] << 8 | data[at + 9] << 16
            if incompatible & ~SIGNED:
                # A flag this reader does not understand changes the frame's meaning.
                counts['bad'] = counts.get('bad', 0) + 1
                at += 1
                continue
            signature = 13 if incompatible & SIGNED else 0
        end = at + header + length + 2
        if end + signature > len(data):
            counts['bad'] = counts.get('bad', 0) + 1
            at += 1
            continue
        message = MESSAGES.get(number)
        if message is None:
            # Its checksum cannot be verified without its layout; only its place in the sequence is used.
            counts['unknown'] = counts.get('unknown', 0) + 1
            found.append(Frame(system, component, sequence, number, None, None))
            at = end + signature
            continue
        expected = x25(bytes((message.crc_extra,)), x25(data[at + 1:end - 2]))
        if expected != (data[end - 2] | data[end - 1] << 8):
            counts['bad'] = counts.get('bad', 0) + 1
            at += 1
            continue
        found.append(Frame(system, component, sequence, number, message.name, message.decode(data[at + header:end - 2])))
        at = end + signature
    return found


def pack(name, sequence=0, system=1, component=1, version=2, **values):
    """One frame carrying these values. For tests and stand-in senders only."""
    message = BY_NAME[name]
    payload = message.encode(**values)
    if version == 2:
        payload = payload.rstrip(b'\0') or b'\0'
        head = bytes((len(payload), 0, 0, sequence & 0xFF, system, component)) + message.number.to_bytes(3, 'little')
        magic = V2
    else:
        if message.number > 255:
            raise ValueError('message does not fit a v1 frame')
        head = bytes((len(payload), sequence & 0xFF, system, component, message.number))
        magic = V1
    crc = x25(bytes((message.crc_extra,)), x25(head + payload))
    return bytes((magic,)) + head + payload + crc.to_bytes(2, 'little')
