"""Measures the WAVs drone_sound_check.mjs renders: pitch against the blade-passing frequency that
was asked for, level against distance, the Doppler shift of a pass, what the field alone sounds
like. Prints a report, writes it as JSON and draws a spectrogram of every scene.

    python drone_sound_measure.py <folder with the WAVs and their JSON>
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np


def load(path):
    with wave.open(str(path), 'rb') as handle:
        rate, channels, frames = handle.getframerate(), handle.getnchannels(), handle.getnframes()
        data = np.frombuffer(handle.readframes(frames), dtype='<i2').astype(np.float64) / 32768
    return rate, data.reshape(-1, channels)


def db(value):
    return 20 * np.log10(max(float(value), 1e-9))


def rms(samples):
    return float(np.sqrt(np.mean(np.square(samples)))) if len(samples) else 0.0


def spectrum(samples, rate):
    window = np.hanning(len(samples))
    return np.fft.rfftfreq(len(samples), 1 / rate), np.abs(np.fft.rfft(samples * window)) / (np.sum(window) / 2)


def peak_near(samples, rate, expected, tolerance=.08):
    """The strongest line within `tolerance` of `expected` Hz, refined between bins."""
    freqs, mags = spectrum(samples, rate)
    band = (freqs > expected * (1 - tolerance)) & (freqs < expected * (1 + tolerance))
    if not band.any():
        return None, 0.0
    index = np.argmax(np.where(band, mags, 0))
    if 0 < index < len(mags) - 1:
        a, b, c = np.log(mags[index - 1:index + 2] + 1e-12)
        index = index + .5 * (a - c) / (a - 2 * b + c)
    return float(index * rate / len(samples)), float(mags[int(round(index))])


def band_level(samples, rate, low, high):
    freqs, mags = spectrum(samples, rate)
    band = (freqs >= low) & (freqs < high)
    return db(np.sqrt(np.sum(np.square(mags[band])) / 2))


def spectrogram(path, mono, rate, top=8000):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    figure, axis = plt.subplots(figsize=(11, 4.2), dpi=110)
    axis.specgram(mono, NFFT=4096, Fs=rate, noverlap=3072, cmap='magma', vmin=-150, vmax=-50)
    axis.set_ylim(0, top)
    axis.set_xlabel('s')
    axis.set_ylabel('Hz')
    axis.set_title(path.stem)
    figure.tight_layout()
    figure.savefig(path.with_suffix('.png'))
    plt.close(figure)


def main(folder):
    folder = Path(folder)
    report = {}
    for path in sorted(folder.glob('*.wav')):
        rate, data = load(path)
        mono = data.mean(axis=1)
        meta = json.loads(path.with_suffix('.json').read_text(encoding='utf-8'))
        frames = meta['frames']
        entry = {'seconds': round(len(mono) / rate, 2), 'peak': round(float(np.abs(data).max()), 3), 'rms_db': round(db(rms(mono)), 1),
                 'clipped_samples': int(np.sum(np.abs(data) >= .999))}
        name = path.stem
        if name.startswith('hover_'):
            steady = mono[int(1.5 * rate):int(3.5 * rate)]
            asked = float(np.mean(frames[-1]['blade_pass_hz']))
            found, _ = peak_near(steady, rate, asked)
            harmonics = [round(band_level(steady, rate, asked * k * .94, asked * k * 1.06) - band_level(steady, rate, asked * .94, asked * 1.06), 1)
                         for k in range(2, 7)]
            freqs, mags = spectrum(steady, rate)
            entry.update(blade_pass_asked_hz=round(asked, 1), blade_pass_found_hz=round(found, 1) if found else None,
                         harmonics_db_re_first=harmonics, rush_2_6k_db=round(band_level(steady, rate, 2000, 6000), 1),
                         tones_below_1k_db=round(band_level(steady, rate, 60, 1000), 1),
                         centroid_hz=round(float(np.sum(freqs * mags ** 2) / np.sum(mags ** 2))))
        if name == 'distance_steps':
            levels = [round(db(rms(mono[int((2 * i + .9) * rate):int((2 * i + 1.9) * rate)])), 1) for i in range(5)]
            highs = [round(band_level(mono[int((2 * i + .9) * rate):int((2 * i + 1.9) * rate)], rate, 4000, 9000), 1) for i in range(5)]
            entry.update(distances_m=[10, 20, 40, 80, 160], level_db=levels, step_db=[round(b - a, 1) for a, b in zip(levels, levels[1:])],
                         above_4k_db=highs, above_4k_step_db=[round(b - a, 1) for a, b in zip(highs, highs[1:])])
        if name == 'flyby':
            asked = float(np.mean(frames[0]['blade_pass_hz']))
            track = []
            for second in np.arange(.5, len(mono) / rate - .5, .5):
                piece = mono[int((second - .25) * rate):int((second + .25) * rate)]
                found, _ = peak_near(piece, rate, asked, .09)
                track.append((round(float(second), 1), round(found / asked, 4) if found else None, round(db(rms(piece)), 1)))
            loudest = max(track, key=lambda row: row[2])
            closest = min(frames, key=lambda frame: frame['distance_m'])
            coming = [row[1] for row in track if 1 <= row[0] <= 6.5 and row[1]]
            going = [row[1] for row in track if 10 <= row[0] <= 15 and row[1]]
            entry.update(pitch_ratio_approaching=round(float(np.median(coming)), 4), pitch_ratio_receding=round(float(np.median(going)), 4), expected_ratios=[round(343 / (343 - 15 * .99), 4), round(343 / (343 + 15 * .99), 4)],
                         loudest_at_s=loudest[0], closest_at_s=round(closest['time'], 2), closest_m=round(closest['distance_m'], 1),
                         level_far_db=track[1][2], level_closest_db=loudest[2], track=track)
        if name == 'trainer_takeoff':
            rows = []
            for second in (2.5, 4, 6, 8, 11, 14):
                piece = mono[int((second - .3) * rate):int((second + .3) * rate)]
                frame = min(frames, key=lambda f: abs(f['time'] - second))
                asked = frame['blade_pass_hz'][0]
                found, _ = peak_near(piece, rate, asked, .1) if asked else (None, 0)
                rows.append({'s': second, 'asked_hz': round(asked, 1), 'found_hz': round(found, 1) if found else None, 'distance_m': round(frame['distance_m'], 1),
                             'level_db': round(db(rms(piece)), 1), 'rumble_30_200_db': round(band_level(piece, rate, 30, 200), 1)})
            entry['moments'] = rows
        if name == 'trainer_taxi':
            piece = mono[int(2 * rate):int(6 * rate)]
            entry.update(rumble_30_200_db=round(band_level(piece, rate, 30, 200), 1), tones_200_2k_db=round(band_level(piece, rate, 200, 2000), 1))
        if name.startswith('field_') or name == 'glider_pass':
            entry.update(low_20_200_db=round(band_level(mono, rate, 20, 200), 1), mid_200_2k_db=round(band_level(mono, rate, 200, 2000), 1),
                         birds_2500_6500_db=round(band_level(mono, rate, 2500, 6500), 1), insects_4200_4900_db=round(band_level(mono, rate, 4200, 4900), 1))
            # How many separate calls: bursts of energy in the bird band.
            step = int(.02 * rate)
            band = np.array([band_level(mono[i:i + step * 2], rate, 2500, 6500) for i in range(0, len(mono) - step * 2, step)])
            floor = np.median(band)
            loud = band > floor + 12
            entry['bird_bursts'] = int(np.sum(loud[1:] & ~loud[:-1]))
            entry['left_right_correlation'] = round(float(np.corrcoef(data[:, 0], data[:, 1])[0, 1]), 2)
        if name.startswith('view_'):
            entry.update(low_20_300_db=round(band_level(mono, rate, 20, 300), 1), above_4k_db=round(band_level(mono, rate, 4000, 12000), 1))
        if name == 'events':
            entry.update(touchdown_peak=round(float(np.abs(mono[int(2 * rate):int(2.4 * rate)]).max()), 3),
                         collision_peak=round(float(np.abs(mono[int(4 * rate):int(4.5 * rate)]).max()), 3),
                         before_touchdown_peak=round(float(np.abs(mono[int(1.5 * rate):int(1.95 * rate)]).max()), 3),
                         arrival_delay_expected_s=round(15 / 343, 3))
        spectrogram(path, mono, rate, 8000 if not name.startswith('field') else 10000)
        report[name] = entry
    (folder / 'measured.json').write_text(json.dumps(report, indent=1), encoding='utf-8')
    for name, entry in report.items():
        print(name, json.dumps({k: v for k, v in entry.items() if k != 'track'}))
    return report


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '.')
